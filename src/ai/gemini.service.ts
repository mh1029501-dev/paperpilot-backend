import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type GeminiModelRole = 'primary' | 'reasoning' | 'extraction';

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

@Injectable()
export class GeminiService {
  constructor(private config: ConfigService) {}

  getModelConfig() {
    const primary =
      this.config.get<string>('GEMINI_PRIMARY_MODEL') ||
      this.config.get<string>('GEMINI_MODEL') ||
      'gemini-4-hydrogen';
    const reasoning =
      this.config.get<string>('GEMINI_REASONING_MODEL') || 'gemini-4-neon';
    const extraction =
      this.config.get<string>('GEMINI_EXTRACTION_MODEL') ||
      'gemini-3.5-flash-lite';
    const embedding =
      this.config.get<string>('GEMINI_EMBEDDING_MODEL') || 'gemini-embedding-2';

    return { primary, reasoning, extraction, embedding };
  }

  private resolveModel(role: GeminiModelRole = 'primary', explicitModel?: string): string {
    if (explicitModel && explicitModel.trim()) return explicitModel.trim();
    const cfg = this.getModelConfig();
    if (role === 'reasoning') return cfg.reasoning;
    if (role === 'extraction') return cfg.extraction;
    return cfg.primary;
  }

  private isGemini4Model(modelName: string): boolean {
    return /^gemini-4-/i.test(modelName.trim());
  }

  private async callGenerateEndpoint({
    apiKey,
    model,
    prompt,
    systemInstruction,
    inlineData,
    expectJson,
  }: {
    apiKey: string;
    model: string;
    prompt: string;
    systemInstruction?: string;
    inlineData?: { mimeType: string; base64Data: string } | null;
    expectJson?: boolean;
  }): Promise<any> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const parts: any[] = [{ text: prompt }];
    if (inlineData) {
      parts.push({
        inlineData: {
          mimeType: inlineData.mimeType,
          data: inlineData.base64Data,
        },
      });
    }

    const generationConfig: Record<string, any> = {};
    if (!this.isGemini4Model(model)) {
      generationConfig.temperature = 0.25;
    }
    if (expectJson) {
      generationConfig.responseMimeType = 'application/json';
    }

    const body: any = {
      contents: [{ role: 'user', parts }],
      ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    };

    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    let lastStatus = 0;
    let lastErrText = '';

    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
      });

      if (res.ok) {
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        if (!text) {
          throw new Error('Empty response received from Gemini AI.');
        }

        if (expectJson) {
          return this.parseJsonSafe(text);
        }
        return text;
      }

      lastStatus = res.status;
      lastErrText = await res.text();

      // Retry once on transient 503/500/429
      if ((res.status === 503 || res.status === 500) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 900));
        continue;
      }
      break;
    }

    const error: any = new Error(
      `Gemini API Error (${lastStatus}) [${model}]: ${lastErrText}`,
    );
    error.statusCode = lastStatus;
    throw error;
  }

  private parseJsonSafe(rawText: string): any {
    const cleaned = String(rawText || '')
      .replace(/```json/gi, '')
      .replace(/```/g, '')
      .trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      const firstObj = cleaned.indexOf('{');
      const lastObj = cleaned.lastIndexOf('}');
      if (firstObj !== -1 && lastObj > firstObj) {
        try {
          return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
        } catch {
          // fall through
        }
      }
      const firstArr = cleaned.indexOf('[');
      const lastArr = cleaned.lastIndexOf(']');
      if (firstArr !== -1 && lastArr > firstArr) {
        return JSON.parse(cleaned.slice(firstArr, lastArr + 1));
      }
      throw new Error('Failed to parse structured JSON response from Gemini AI.');
    }
  }

  async generate({
    prompt,
    systemInstruction = '',
    inlineData = null,
    expectJson = false,
    role = 'primary',
    model: explicitModel,
  }: {
    prompt: string;
    systemInstruction?: string;
    inlineData?: { mimeType: string; base64Data: string } | null;
    expectJson?: boolean;
    role?: GeminiModelRole;
    model?: string;
  }) {
    const apiKey = this.config.get<string>('GEMINI_API_KEY');
    if (!apiKey) {
      throw new Error(
        'GEMINI_API_KEY is missing in backend environment variables (.env).',
      );
    }

    const targetModel = this.resolveModel(role, explicitModel);
    const cfg = this.getModelConfig();

    try {
      return await this.callGenerateEndpoint({
        apiKey,
        model: targetModel,
        prompt,
        systemInstruction,
        inlineData,
        expectJson,
      });
    } catch (err: any) {
      // If optional reasoning model (e.g., gemini-4-neon) or unavailable model fails with 403/404/429,
      // gracefully fallback to primary/extraction model instead of crashing
      const status = err?.statusCode || 0;
      const fallbackOrder = [cfg.primary, cfg.extraction].filter(
        (m) => m && m !== targetModel,
      );

      if ((status === 403 || status === 404 || status === 429) && fallbackOrder.length > 0) {
        for (const fallbackModel of fallbackOrder) {
          try {
            return await this.callGenerateEndpoint({
              apiKey,
              model: fallbackModel,
              prompt,
              systemInstruction,
              inlineData,
              expectJson,
            });
          } catch {
            // Try next fallback
          }
        }
      }
      throw err;
    }
  }

  async embedText(text: string): Promise<number[]> {
    const apiKey = this.config.get<string>('GEMINI_API_KEY');
    if (!apiKey) {
      throw new Error(
        'GEMINI_API_KEY is missing in backend environment variables (.env).',
      );
    }

    const cleanText = String(text || '').trim().slice(0, 8000);
    if (!cleanText) return [];

    const { embedding: model } = this.getModelConfig();
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:embedContent`;

    const tryEmbed = async (withDim: boolean) => {
      const payload: any = {
        content: { parts: [{ text: cleanText }] },
        ...(withDim ? { outputDimensionality: 768 } : {}),
      };
      return fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
      });
    };

    let res = await tryEmbed(true);
    if (!res.ok && res.status === 400) {
      res = await tryEmbed(false);
    }

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(
        `Gemini Embedding Error (${res.status}) [${model}]: ${errText}`,
      );
    }

    const data = await res.json();
    const values = data?.embedding?.values;
    return Array.isArray(values) ? values.map((v: any) => Number(v) || 0) : [];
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
      role: 'extraction',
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