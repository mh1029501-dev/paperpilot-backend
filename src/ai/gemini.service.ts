import { Injectable } from '@nestjs/common';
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

@Injectable()
export class GeminiService {
  constructor(private config: ConfigService) {}

  async generate({
    prompt,
    systemInstruction = '',
    inlineData = null,
    expectJson = false,
  }: {
    prompt: string;
    systemInstruction?: string;
    inlineData?: { mimeType: string; base64Data: string } | null;
    expectJson?: boolean;
  }) {
    const apiKey = this.config.get<string>('GEMINI_API_KEY');
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is missing in .env');
    }

    const model =
      this.config.get<string>('GEMINI_MODEL') || 'gemini-3.5-flash-lite';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    const parts: any[] = [{ text: prompt }];
    if (inlineData) {
      parts.push({
        inlineData: {
          mimeType: inlineData.mimeType,
          data: inlineData.base64Data,
        },
      });
    }

    const body: any = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0.3,
        ...(expectJson ? { responseMimeType: 'application/json' } : {}),
      },
    };

    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API Error (${res.status}): ${errText}`);
    }

    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!text) {
      throw new Error('Empty response received from Gemini AI.');
    }

    if (expectJson) {
      const cleaned = text.replace(/```json|```/g, '').trim();
      try {
        return JSON.parse(cleaned);
      } catch {
        const firstBrace = cleaned.indexOf('{');
        const lastBrace = cleaned.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace > firstBrace) {
          return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        }
        throw new Error('Failed to parse JSON response from Gemini AI.');
      }
    }
    return text;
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