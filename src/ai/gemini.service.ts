import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface ChapterAiAnalysisResult {
  overview: string;
  importantTopics: string[];
  keyConcepts: string[];
  shortQuestions: { question: string; answer: string }[];
  longQuestions: { question: string; outline: string }[];
  mcqs: {
    question: string;
    options: string[];
    correctAnswer: string;
    explanation: string;
  }[];
  definitions: { term: string; definition: string }[];
  examPrepMaterial: string;
}

export type GeminiModelRole = 'primary' | 'reasoning' | 'extraction';

export interface GenerateOptions {
  prompt: string;
  systemInstruction?: string;
  inlineData?: { mimeType: string; base64Data: string } | null;
  expectJson?: boolean;
  model?: string;
  modelRole?: GeminiModelRole;
  role?: GeminiModelRole;
  temperature?: number;
  maxOutputTokens?: number;
}

@Injectable()
export class GeminiService {
  private readonly logger = new Logger(GeminiService.name);

  // Cache models that return free-tier limit: 0 / 403 / 404 so we skip them instantly
  private readonly unavailableModels = new Map<string, number>();
  private readonly ZERO_QUOTA_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours
  private readonly SHORT_COOLDOWN_MS = 60 * 1000; // 1 minute for transient RPM limit

  constructor(private config: ConfigService) {}

  get primaryModel(): string {
    return (
      this.config.get<string>('GEMINI_PRIMARY_MODEL')?.trim() ||
      'gemini-4-hydrogen'
    );
  }

  get reasoningModel(): string {
    return (
      this.config.get<string>('GEMINI_REASONING_MODEL')?.trim() ||
      'gemini-4-neon'
    );
  }

  get extractionModel(): string {
    return (
      this.config.get<string>('GEMINI_EXTRACTION_MODEL')?.trim() ||
      'gemini-3.5-flash-lite'
    );
  }

  get embeddingModel(): string {
    return (
      this.config.get<string>('GEMINI_EMBEDDING_MODEL')?.trim() ||
      'gemini-embedding-2'
    );
  }

  getPrimaryModel(): string {
    return this.primaryModel;
  }

  getReasoningModel(): string {
    return this.reasoningModel;
  }

  getExtractionModel(): string {
    return this.extractionModel;
  }

  getEmbeddingModel(): string {
    return this.embeddingModel;
  }

  getModelConfig() {
    return {
      primaryModel: this.primaryModel,
      reasoningModel: this.reasoningModel,
      extractionModel: this.extractionModel,
      embeddingModel: this.embeddingModel,
    };
  }

  private getApiKey(): string {
    const apiKey = this.config.get<string>('GEMINI_API_KEY')?.trim();
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is missing in backend environment.');
    }
    return apiKey;
  }

  private isModelTemporarilySkipped(model: string): boolean {
    const until = this.unavailableModels.get(model);
    if (!until) return false;
    if (Date.now() >= until) {
      this.unavailableModels.delete(model);
      return false;
    }
    return true;
  }

  private markModelUnavailable(model: string, durationMs: number, reason: string) {
    this.unavailableModels.set(model, Date.now() + durationMs);
    this.logger.warn(
      `Skipping Gemini model [${model}] for ${Math.round(durationMs / 1000)}s (${reason})`,
    );
  }

  private buildModelChain(
    explicitModel?: string,
    effectiveRole: GeminiModelRole = 'primary',
  ): string[] {
    const ordered: string[] = [];

    const addUnique = (m?: string) => {
      const clean = (m || '').trim();
      if (clean && !ordered.includes(clean)) {
        ordered.push(clean);
      }
    };

    if (explicitModel) {
      addUnique(explicitModel);
    }

    if (effectiveRole === 'reasoning') {
      addUnique(this.reasoningModel);
      addUnique(this.primaryModel);
      addUnique(this.extractionModel);
    } else if (effectiveRole === 'extraction') {
      addUnique(this.extractionModel);
      addUnique(this.primaryModel);
    } else {
      addUnique(this.primaryModel);
      addUnique(this.extractionModel);
    }

    // Hard safety fallbacks (valid non-deprecated free-tier-capable models)
    addUnique('gemini-4-hydrogen');
    addUnique('gemini-3.5-flash-lite');

    const available = ordered.filter((m) => !this.isModelTemporarilySkipped(m));
    // Always keep at least the free-tier-safe models even if cooldowns overlap
    return available.length > 0
      ? available
      : [this.primaryModel, this.extractionModel].filter(
          (v, i, arr) => Boolean(v) && arr.indexOf(v) === i,
        );
  }

  private isGemini4Model(model: string): boolean {
    return /^gemini-4-/i.test(model.trim());
  }

  private isZeroQuotaError(status: number, errText: string): boolean {
    if (status === 403 || status === 404) return true;
    if (status === 429) {
      const lower = errText.toLowerCase();
      return (
        lower.includes('limit: 0') ||
        lower.includes('free_tier') && lower.includes('limit: 0') ||
        lower.includes('not available on free tier')
      );
    }
    return false;
  }

  private isFallbackableStatus(status: number): boolean {
    return [403, 404, 429, 500, 502, 503, 504].includes(status);
  }

  private parseJsonSafely(rawText: string): any {
    const cleaned = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .replace(/```json|```/gi, '')
      .trim();

    try {
      return JSON.parse(cleaned);
    } catch {
      const firstObj = cleaned.indexOf('{');
      const lastObj = cleaned.lastIndexOf('}');
      const firstArr = cleaned.indexOf('[');
      const lastArr = cleaned.lastIndexOf(']');

      const candidates: string[] = [];
      if (firstObj !== -1 && lastObj > firstObj) {
        candidates.push(cleaned.slice(firstObj, lastObj + 1));
      }
      if (firstArr !== -1 && lastArr > firstArr) {
        candidates.push(cleaned.slice(firstArr, lastArr + 1));
      }

      // Try whichever bracket appeared earlier first
      candidates.sort((a, b) => cleaned.indexOf(a) - cleaned.indexOf(b));

      for (const candidate of candidates) {
        try {
          return JSON.parse(candidate);
        } catch {
          // continue trying
        }
      }

      throw new Error('Failed to parse structured JSON response from Gemini AI.');
    }
  }

  private async sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async callGenerateEndpoint(params: {
    apiKey: string;
    model: string;
    prompt: string;
    systemInstruction: string;
    inlineData: { mimeType: string; base64Data: string } | null;
    expectJson: boolean;
    temperature: number;
    maxOutputTokens?: number;
  }): Promise<{ ok: boolean; status: number; text?: string; errText?: string }> {
    const {
      apiKey,
      model,
      prompt,
      systemInstruction,
      inlineData,
      expectJson,
      temperature,
      maxOutputTokens,
    } = params;

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent`;

    const parts: any[] = [{ text: prompt }];
    if (inlineData?.base64Data) {
      parts.push({
        inlineData: {
          mimeType: inlineData.mimeType || 'application/pdf',
          data: inlineData.base64Data,
        },
      });
    }

    const generationConfig: Record<string, any> = {};
    // Gemini 4 models reject temperature/topP/topK — omit them cleanly
    if (!this.isGemini4Model(model) && typeof temperature === 'number') {
      generationConfig.temperature = temperature;
    }
    if (expectJson) {
      generationConfig.responseMimeType = 'application/json';
    }
    if (typeof maxOutputTokens === 'number' && maxOutputTokens > 0) {
      generationConfig.maxOutputTokens = maxOutputTokens;
    }

    const body: Record<string, any> = {
      contents: [{ role: 'user', parts }],
    };

    if (Object.keys(generationConfig).length > 0) {
      body.generationConfig = generationConfig;
    }

    if (systemInstruction && systemInstruction.trim()) {
      body.systemInstruction = {
        parts: [{ text: systemInstruction.trim() }],
      };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 50000);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text();
        return { ok: false, status: res.status, errText };
      }

      const data = await res.json();
      const responseParts = data?.candidates?.[0]?.content?.parts || [];
      const text = responseParts
        .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
        .join('')
        .trim();

      if (!text) {
        return {
          ok: false,
          status: 502,
          errText: 'Empty response received from Gemini AI.',
        };
      }

      return { ok: true, status: 200, text };
    } catch (err: any) {
      const msg =
        err?.name === 'AbortError'
          ? 'Gemini API request timed out.'
          : err?.message || 'Network error while calling Gemini API.';
      return { ok: false, status: 504, errText: msg };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async generate({
    prompt,
    systemInstruction = '',
    inlineData = null,
    expectJson = false,
    model,
    modelRole,
    role,
    temperature = 0.3,
    maxOutputTokens,
  }: GenerateOptions): Promise<any> {
    const apiKey = this.getApiKey();
    const effectiveRole: GeminiModelRole = modelRole || role || 'primary';
    const modelChain = this.buildModelChain(model, effectiveRole);

    let lastStatus = 500;
    let lastErrorSummary = 'AI service is temporarily unavailable.';

    for (const candidateModel of modelChain) {
      // Allow up to 2 attempts on transient 5xx/RPM errors, but 0 retries on limit: 0
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await this.callGenerateEndpoint({
          apiKey,
          model: candidateModel,
          prompt,
          systemInstruction,
          inlineData,
          expectJson,
          temperature,
          maxOutputTokens,
        });

        if (result.ok && result.text) {
          if (expectJson) {
            return this.parseJsonSafely(result.text);
          }
          return result.text;
        }

        const status = result.status || 500;
        const errText = result.errText || 'Unknown Gemini error';
        lastStatus = status;

        // If paid-only / zero-quota / missing model -> immediately cache & move to next model
        if (this.isZeroQuotaError(status, errText)) {
          this.markModelUnavailable(
            candidateModel,
            this.ZERO_QUOTA_COOLDOWN_MS,
            `HTTP ${status} quota/access unavailable`,
          );
          lastErrorSummary = `Model ${candidateModel} is unavailable on the current API tier.`;
          break; // switch immediately to next model in chain
        }

        // If transient 429 RPM or 5xx -> retry once after short delay, then move to next model
        if (this.isFallbackableStatus(status)) {
          lastErrorSummary =
            status === 429
              ? 'AI rate limit reached temporarily. Retrying with fallback model.'
              : `Gemini model ${candidateModel} returned HTTP ${status}.`;

          if (attempt === 0) {
            await this.sleep(1200);
            continue;
          }

          if (status === 429) {
            this.markModelUnavailable(
              candidateModel,
              this.SHORT_COOLDOWN_MS,
              'temporary 429 RPM limit',
            );
          }
          break; // move to next fallback model
        }

        // Non-fallbackable 400 error (e.g., invalid request payload)
        this.logger.error(
          `Gemini API Error (${status}) [${candidateModel}]: ${errText.slice(0, 400)}`,
        );
        if (status === 400 && errText.toLowerCase().includes('api key')) {
          throw new Error(
            'Gemini API key is invalid. Please check GEMINI_API_KEY in backend settings.',
          );
        }
        throw new Error(
          `AI request failed (${status}). Please try again with a shorter prompt or fewer questions.`,
        );
      }
    }

    this.logger.error(
      `All Gemini models in fallback chain [${modelChain.join(', ')}] failed. Last status: ${lastStatus}.`,
    );

    if (lastStatus === 429) {
      throw new Error(
        'AI quota is temporarily busy right now. Please wait 30–60 seconds and click Generate Classic AI Quiz again.',
      );
    }

    throw new Error(
      `AI service could not complete the request right now (${lastErrorSummary}). Please try again in a moment.`,
    );
  }

  async embedText(text: string): Promise<number[]> {
    const cleanText = (text || '').trim().slice(0, 8000);
    if (!cleanText) return [];

    try {
      const apiKey = this.getApiKey();
      const model = this.embeddingModel;
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model,
      )}:embedContent`;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 20000);

      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            model: `models/${model}`,
            content: {
              parts: [{ text: cleanText }],
            },
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const errText = await res.text();
          this.logger.warn(
            `Embedding API (${res.status}) [${model}]: ${errText.slice(0, 200)}`,
          );
          return [];
        }

        const data = await res.json();
        const values = data?.embedding?.values;
        return Array.isArray(values) ? values.map(Number) : [];
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (err: any) {
      this.logger.warn(`Embedding skipped due to error: ${err?.message || err}`);
      return [];
    }
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    const results: number[][] = [];
    for (const t of texts) {
      results.push(await this.embedText(t));
    }
    return results;
  }

  async analyzeBookChapter({
    className,
    subjectName,
    bookTitle,
    chapterNumber,
    chapterTitle,
    chapterText,
  }: {
    className: string;
    subjectName: string;
    bookTitle: string;
    chapterNumber: number;
    chapterTitle: string;
    chapterText: string;
  }): Promise<ChapterAiAnalysisResult> {
    const trimmedText = (chapterText || '').trim().slice(0, 24000);

    const systemInstruction = `You are an expert Pakistani board exam curriculum analyst for Paper Pilot AI (${className} ${subjectName}).
Analyze ONLY the actual uploaded textbook chapter content provided below.
CRITICAL RULES:
- Do NOT invent random or unrelated content outside the provided textbook text.
- Every topic, question, MCQ, definition, and exam tip MUST come directly from the provided chapter text.
- Return valid JSON matching the exact requested schema.`;

    const prompt = `Book: "${bookTitle}"
Class: ${className}
Subject: ${subjectName}
Chapter ${chapterNumber}: ${chapterTitle}

--- ACTUAL TEXTBOOK CHAPTER CONTENT ---
${trimmedText}
--- END OF CHAPTER CONTENT ---

Generate comprehensive, board-exam-ready learning material strictly based on the above chapter content in this exact JSON structure:
{
  "overview": "2-3 sentence concise chapter summary based on the text",
  "importantTopics": ["5 to 8 key exam-relevant topics from this chapter"],
  "keyConcepts": ["5 to 8 clear key concepts / main ideas explained concisely"],
  "shortQuestions": [
    { "question": "Important short question from this chapter", "answer": "Clear 2-4 line board-exam answer" }
  ],
  "longQuestions": [
    { "question": "Important long / essay / analytical question from this chapter", "outline": "Structured detailed answer points / essay outline" }
  ],
  "mcqs": [
    {
      "question": "Board-style MCQ based directly on this chapter",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctAnswer": "Exact matching text of the correct option",
      "explanation": "Short reason based on the chapter"
    }
  ],
  "definitions": [
    { "term": "Important term / vocabulary word / literary device from chapter", "definition": "Clear definition & context from chapter" }
  ],
  "examPrepMaterial": "Structured exam preparation guide: high-yield points, common board mistakes to avoid, and quick revision checklist for this chapter."
}

Requirements:
- Provide at least 6 shortQuestions, 3 longQuestions, 8 mcqs (each with 4 options), and 6 definitions directly grounded in the chapter text.`;

    const raw = await this.generate({
      prompt,
      systemInstruction,
      expectJson: true,
      modelRole: 'primary',
    });

    return {
      overview: typeof raw?.overview === 'string' ? raw.overview : '',
      importantTopics: Array.isArray(raw?.importantTopics)
        ? raw.importantTopics.map(String)
        : [],
      keyConcepts: Array.isArray(raw?.keyConcepts)
        ? raw.keyConcepts.map(String)
        : [],
      shortQuestions: Array.isArray(raw?.shortQuestions)
        ? raw.shortQuestions.map((q: any) => ({
            question: String(q?.question || ''),
            answer: String(q?.answer || ''),
          }))
        : [],
      longQuestions: Array.isArray(raw?.longQuestions)
        ? raw.longQuestions.map((q: any) => ({
            question: String(q?.question || ''),
            outline: String(q?.outline || ''),
          }))
        : [],
      mcqs: Array.isArray(raw?.mcqs)
        ? raw.mcqs.map((m: any) => ({
            question: String(m?.question || ''),
            options: Array.isArray(m?.options) ? m.options.map(String) : [],
            correctAnswer: String(m?.correctAnswer || ''),
            explanation: String(m?.explanation || ''),
          }))
        : [],
      definitions: Array.isArray(raw?.definitions)
        ? raw.definitions.map((d: any) => ({
            term: String(d?.term || ''),
            definition: String(d?.definition || ''),
          }))
        : [],
      examPrepMaterial:
        typeof raw?.examPrepMaterial === 'string' ? raw.examPrepMaterial : '',
    };
  }
}