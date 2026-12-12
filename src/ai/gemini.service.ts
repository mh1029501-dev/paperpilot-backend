import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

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
}