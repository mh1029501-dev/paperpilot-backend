import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { PDFDocument } from 'pdf-lib';
import {
  Book,
  BookDocument,
  Chapter,
  ChapterDocument,
  ClassLevel,
  ClassLevelDocument,
  QuizAttempt,
  QuizAttemptDocument,
  RecordedLecture,
  RecordedLectureDocument,
  StudentProfile,
  StudentProfileDocument,
  Subject,
  SubjectDocument,
  WeaknessReport,
  WeaknessReportDocument,
} from '../schemas/schemas';
import {
  SubjectPlaylist,
  SubjectPlaylistDocument,
} from '../playlists/playlist.schema';
import {
  TextbookPage,
  TextbookPageDocument,
  TextbookTopic,
  TextbookTopicDocument,
} from './textbook-quiz.schema';
import { GeminiService } from '../ai/gemini.service';
import { classifyLearningLevel } from '../ai/syllabus-paper.service';

interface DetectedChapterRange {
  number: number;
  title: string;
  startPdfPage: number;
  endPdfPage: number;
  printedStartPage: number;
  printedEndPage: number;
}

@Injectable()
export class TextbookQuizService {
  constructor(
    private readonly gemini: GeminiService,
    @InjectModel(Book.name) private bookModel: Model<BookDocument>,
    @InjectModel(ClassLevel.name) private classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(Chapter.name) private chapterModel: Model<ChapterDocument>,
    @InjectModel(TextbookPage.name)
    private pageModel: Model<TextbookPageDocument>,
    @InjectModel(TextbookTopic.name)
    private topicModel: Model<TextbookTopicDocument>,
    @InjectModel(QuizAttempt.name) private quizModel: Model<QuizAttemptDocument>,
    @InjectModel(WeaknessReport.name)
    private weaknessModel: Model<WeaknessReportDocument>,
    @InjectModel(RecordedLecture.name)
    private lectureModel: Model<RecordedLectureDocument>,
    @InjectModel(SubjectPlaylist.name)
    private playlistModel: Model<SubjectPlaylistDocument>,
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
  ) {}

  private cosineSimilarity(a: number[], b: number[]): number {
    if (
      !Array.isArray(a) ||
      !Array.isArray(b) ||
      a.length === 0 ||
      a.length !== b.length
    ) {
      return 0;
    }
    let dot = 0;
    let magA = 0;
    let magB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      magA += a[i] * a[i];
      magB += b[i] * b[i];
    }
    const denom = Math.sqrt(magA) * Math.sqrt(magB);
    return denom > 0 ? dot / denom : 0;
  }

  private normalizeText(s: string): string {
    return String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private isFuzzyWordMatch(a: string, b: string): boolean {
    if (!a || !b) return false;
    if (a === b || a.includes(b) || b.includes(a)) return true;
    if (Math.abs(a.length - b.length) > 2 || Math.min(a.length, b.length) < 4) {
      return false;
    }
    let mismatches = 0;
    const minLen = Math.min(a.length, b.length);
    for (let i = 0; i < minLen; i++) {
      if (a[i] !== b[i]) mismatches += 1;
      if (mismatches > 2) return false;
    }
    return mismatches <= 2;
  }

  // Slice ONLY the exact PDF pages belonging to a chapter for Gemini Multimodal OCR & Reading
  private async sliceChapterPdfBase64(
    pdfUrl: string,
    startPdfPage: number,
    endPdfPage: number,
  ): Promise<{
    inlineData: { mimeType: string; base64Data: string };
    actualStart: number;
    actualEnd: number;
  } | null> {
    try {
      const res = await fetch(pdfUrl);
      if (!res.ok) return null;
      const srcBytes = await res.arrayBuffer();
      const srcDoc = await PDFDocument.load(srcBytes, {
        ignoreEncryption: true,
      });
      const total = srcDoc.getPageCount();
      if (total === 0) return null;

      const startIdx = Math.max(0, Math.min(total - 1, startPdfPage - 1));
      const endIdx = Math.max(startIdx, Math.min(total - 1, endPdfPage - 1));
      const cappedEndIdx = Math.min(endIdx, startIdx + 34);

      const indices: number[] = [];
      for (let i = startIdx; i <= cappedEndIdx; i++) {
        indices.push(i);
      }

      const outDoc = await PDFDocument.create();
      const copiedPages = await outDoc.copyPages(srcDoc, indices);
      copiedPages.forEach((p) => outDoc.addPage(p));
      const outBytes = await outDoc.save();

      // Stay comfortably within Gemini inline PDF size limits (18 MB)
      if (outBytes.length > 18 * 1024 * 1024) {
        return null;
      }

      return {
        inlineData: {
          mimeType: 'application/pdf',
          base64Data: Buffer.from(outBytes).toString('base64'),
        },
        actualStart: startIdx + 1,
        actualEnd: cappedEndIdx + 1,
      };
    } catch {
      return null;
    }
  }

  private extractPrintedPageNumber(pageText: string): number | null {
    const lines = String(pageText || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return null;

    const candidates = [
      lines[0],
      lines[1],
      lines[lines.length - 1],
      lines[lines.length - 2],
    ].filter(Boolean);

    for (const line of candidates) {
      const m = line.match(/^(?:page\s*)?(\d{1,3})$/i);
      if (m) {
        const num = parseInt(m[1], 10);
        if (num >= 1 && num <= 600) return num;
      }
    }
    return null;
  }

  private async updateBookStatus(
    bookId: string | Types.ObjectId,
    processingStatus: string,
    processingProgress: number,
    processingMessage: string,
    extra: Record<string, any> = {},
  ) {
    await this.bookModel.findByIdAndUpdate(bookId, {
      $set: {
        processingStatus,
        processingProgress,
        processingMessage,
        ...extra,
      },
    });
  }

  private async extractAllPdfPages(pdfUrl: string): Promise<{
    totalPages: number;
    pages: {
      pdfPageNumber: number;
      printedPageNumber: number | null;
      text: string;
      isScanned: boolean;
    }[];
  }> {
    const res = await fetch(pdfUrl);
    if (!res.ok) {
      throw new Error(
        `Unable to fetch uploaded textbook PDF (HTTP ${res.status}).`,
      );
    }
    const buffer = Buffer.from(await res.arrayBuffer());

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pdfParse = require('pdf-parse/lib/pdf-parse.js');
    const extractedPages: {
      pdfPageNumber: number;
      printedPageNumber: number | null;
      text: string;
      isScanned: boolean;
    }[] = [];

    let pageCounter = 0;
    const parsed = await pdfParse(buffer, {
      pagerender: (pageData: any) =>
        pageData.getTextContent().then((textContent: any) => {
          pageCounter += 1;
          let lastY: number | null = null;
          let text = '';
          for (const item of textContent.items || []) {
            const y = item?.transform?.[5];
            if (lastY !== null && y !== undefined && Math.abs(y - lastY) > 4) {
              text += '\n';
            }
            text += item.str || '';
            lastY = y ?? lastY;
          }
          const cleaned = text
            .replace(/[ \t]+/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim();

          extractedPages.push({
            pdfPageNumber: pageCounter,
            printedPageNumber: this.extractPrintedPageNumber(cleaned),
            text: cleaned,
            isScanned: cleaned.length < 40,
          });
          return cleaned;
        }),
    });

    const totalPages = Math.max(
      Number(parsed?.numpages || 0),
      extractedPages.length,
    );

    if (extractedPages.length < totalPages) {
      for (let p = extractedPages.length + 1; p <= totalPages; p++) {
        extractedPages.push({
          pdfPageNumber: p,
          printedPageNumber: null,
          text: '',
          isScanned: true,
        });
      }
    }

    return { totalPages, pages: extractedPages };
  }

  private async detectChaptersWithAi(
    bookTitle: string,
    className: string,
    subjectName: string,
    pages: {
      pdfPageNumber: number;
      printedPageNumber: number | null;
      text: string;
      isScanned: boolean;
    }[],
    pdfUrl: string,
  ): Promise<DetectedChapterRange[]> {
    const totalPages = pages.length;
    const nonScannedCount = pages.filter((p) => !p.isScanned).length;

    const digestLines = pages.map((p) => {
      const previewLimit = p.pdfPageNumber <= 12 ? 900 : 280;
      const snippet = (p.text || '[SCANNED / IMAGE PAGE]')
        .replace(/\s+/g, ' ')
        .slice(0, previewLimit);
      return `[PDF_PAGE ${p.pdfPageNumber} | PRINTED ${p.printedPageNumber ?? '?'}] ${snippet}`;
    });

    const digestText = digestLines.join('\n').slice(0, 75000);

    const systemInstruction = `You are a precision Pakistani Textbook Structure & Page-Range Detector for PaperPilot AI.
Your job is to inspect the uploaded textbook PDF and identify EVERY real chapter with its EXACT starting and ending PDF page numbers (1-indexed).
STRICT RULES:
- Use ONLY the actual textbook pages provided (do NOT invent chapters).
- Distinguish between the Table of Contents (front matter) and the ACTUAL chapter body start page!
- Each chapter's endPdfPage must be right before the next chapter's startPdfPage.
- Do NOT include Table of Contents, Preface, Glossary, or Answer Key as a chapter.
- Also provide printedStartPage and printedEndPage.
- Return STRICT JSON only.`;

    const prompt = `Textbook: "${bookTitle}" (${className} ${subjectName})
Total PDF Pages: ${totalPages}

--- PAGE-BY-PAGE DIGEST ---
${digestText}
--- END DIGEST ---

Return STRICT JSON:
{
  "chapters": [
    {
      "number": 1,
      "title": "Exact chapter title from the uploaded textbook",
      "startPdfPage": 5,
      "endPdfPage": 26,
      "printedStartPage": 1,
      "printedEndPage": 22
    }
  ]
}`;

    let inlinePdfData: { mimeType: string; base64Data: string } | null = null;
    if (nonScannedCount < Math.max(3, Math.floor(totalPages * 0.15))) {
      try {
        const res = await fetch(pdfUrl);
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length <= 18 * 1024 * 1024) {
            inlinePdfData = {
              mimeType: 'application/pdf',
              base64Data: buf.toString('base64'),
            };
          } else {
            // If full scanned book > 18MB, send first 12 pages (TOC + Ch 1 start) so Gemini can read the TOC visually
            const tocSlice = await this.sliceChapterPdfBase64(pdfUrl, 1, 12);
            if (tocSlice) inlinePdfData = tocSlice.inlineData;
          }
        }
      } catch {
        // continue with text digest
      }
    }

    const aiRes = await this.gemini.generate({
      prompt,
      systemInstruction,
      inlineData: inlinePdfData,
      expectJson: true,
      role: 'extraction',
    });

    const rawList = Array.isArray(aiRes?.chapters) ? aiRes.chapters : [];
    const cleaned: DetectedChapterRange[] = [];

    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      const num = Number(item?.number) || i + 1;
      const title = String(item?.title || `Chapter ${num}`).trim();
      const startPdf = Math.max(
        1,
        Math.min(totalPages, Number(item?.startPdfPage) || 1),
      );
      const endPdf = Math.max(
        startPdf,
        Math.min(totalPages, Number(item?.endPdfPage) || startPdf),
      );
      const printedStart = Number(item?.printedStartPage) || startPdf;
      const printedEnd = Number(item?.printedEndPage) || endPdf;

      cleaned.push({
        number: num,
        title,
        startPdfPage: startPdf,
        endPdfPage: endPdf,
        printedStartPage: printedStart,
        printedEndPage: printedEnd,
      });
    }

    cleaned.sort(
      (a, b) => a.number - b.number || a.startPdfPage - b.startPdfPage,
    );
    for (let i = 0; i < cleaned.length - 1; i++) {
      if (cleaned[i].endPdfPage >= cleaned[i + 1].startPdfPage) {
        cleaned[i].endPdfPage = Math.max(
          cleaned[i].startPdfPage,
          cleaned[i + 1].startPdfPage - 1,
        );
      }
    }

    return cleaned;
  }

  async processBookStructure(bookId: string): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }

    const book: any = await this.bookModel
      .findById(bookId)
      .populate('classId', 'name')
      .populate('subjectId', 'name');
    if (!book) throw new NotFoundException('Uploaded textbook not found.');

    const className = book.classId?.name || 'Class 9';
    const subjectName = book.subjectId?.name || 'Physics';

    try {
      await this.updateBookStatus(
        book._id,
        'EXTRACTING_PAGES',
        10,
        'Downloading PDF and extracting every textbook page...',
        { extractionError: '' },
      );

      const { totalPages, pages } = await this.extractAllPdfPages(book.pdfUrl);
      if (totalPages === 0 || pages.length === 0) {
        throw new Error('Uploaded PDF has 0 readable pages.');
      }

      const bulkOps = pages.map((p) => ({
        updateOne: {
          filter: { bookId: book._id, pdfPageNumber: p.pdfPageNumber },
          update: {
            $set: {
              bookId: book._id,
              pdfPageNumber: p.pdfPageNumber,
              printedPageNumber: p.printedPageNumber,
              text: p.text,
              isScanned: p.isScanned,
              ocrCompleted: !p.isScanned,
            },
          },
          upsert: true,
        },
      }));
      await this.pageModel.bulkWrite(bulkOps);

      await this.updateBookStatus(
        book._id,
        'DETECTING_CHAPTERS',
        30,
        `Extracted ${totalPages} pages. Detecting exact chapters and PDF page ranges with AI...`,
        { totalPages },
      );

      const detectedChapters = await this.detectChaptersWithAi(
        book.title,
        className,
        subjectName,
        pages,
        book.pdfUrl,
      );

      if (detectedChapters.length === 0) {
        throw new Error(
          'Could not automatically detect chapter boundaries from this PDF. Please verify the PDF or add chapters manually.',
        );
      }

      const savedChapters: any[] = [];
      for (const det of detectedChapters) {
        const chapterPages = pages.filter(
          (p) =>
            p.pdfPageNumber >= det.startPdfPage &&
            p.pdfPageNumber <= det.endPdfPage,
        );
        const combinedRawText = chapterPages
          .map((p) => `[PDF Page ${p.pdfPageNumber}]\n${p.text}`)
          .join('\n\n')
          .slice(0, 80000);

        const totalChapterPages = Math.max(
          1,
          det.endPdfPage - det.startPdfPage + 1,
        );
        const pageRangeLabel = `PDF p.${det.startPdfPage}–${det.endPdfPage} (Book p.${det.printedStartPage}–${det.printedEndPage})`;

        const saved = await this.chapterModel.findOneAndUpdate(
          {
            subjectId: book.subjectId._id || book.subjectId,
            number: det.number,
          },
          {
            $set: {
              number: det.number,
              title: det.title,
              subjectId: book.subjectId._id || book.subjectId,
              bookId: book._id,
              rawText: combinedRawText,
              pageRange: pageRangeLabel,
              startPdfPage: det.startPdfPage,
              endPdfPage: det.endPdfPage,
              printedStartPage: det.printedStartPage,
              printedEndPage: det.printedEndPage,
              totalChapterPages,
              topicsExtracted: false,
            },
          },
          { new: true, upsert: true },
        );

        await this.pageModel.updateMany(
          {
            bookId: book._id,
            pdfPageNumber: { $gte: det.startPdfPage, $lte: det.endPdfPage },
          },
          { $set: { chapterId: saved._id } },
        );

        savedChapters.push(saved);
      }

      await this.updateBookStatus(
        book._id,
        'EXTRACTING_TOPICS',
        45,
        `Detected ${savedChapters.length} chapters across ${totalPages} pages. Ready to extract topics & embeddings.`,
        {
          totalPages,
          totalChapters: savedChapters.length,
          extractionStatus: 'EXTRACTED',
          extractionError: '',
        },
      );

      return {
        ok: true,
        bookId: book._id.toString(),
        totalPages,
        totalChapters: savedChapters.length,
        chapters: savedChapters.map((c) => ({
          id: c._id.toString(),
          number: c.number,
          title: c.title,
          startPdfPage: c.startPdfPage,
          endPdfPage: c.endPdfPage,
          printedStartPage: c.printedStartPage,
          printedEndPage: c.printedEndPage,
          totalChapterPages: c.totalChapterPages,
          topicsExtracted: Boolean(c.topicsExtracted),
        })),
      };
    } catch (err: any) {
      await this.updateBookStatus(
        book._id,
        'FAILED',
        0,
        err?.message || 'Textbook processing failed.',
        {
          extractionStatus: 'FAILED',
          extractionError: err?.message || 'Textbook processing failed.',
        },
      );
      throw new BadRequestException(
        err?.message || 'Textbook processing failed.',
      );
    }
  }

  // Deep Chapter Extraction + Multimodal Vision OCR for Scanned PDFs + Embeddings
  async processChapterTopicsAndEmbeddings(
    bookId: string,
    chapterId: string,
  ): Promise<any> {
    if (!Types.ObjectId.isValid(bookId) || !Types.ObjectId.isValid(chapterId)) {
      throw new BadRequestException('Invalid bookId or chapterId.');
    }

    const [book, chapter] = await Promise.all([
      this.bookModel
        .findById(bookId)
        .populate('classId', 'name')
        .populate('subjectId', 'name')
        .lean(),
      this.chapterModel.findById(chapterId),
    ]);

    if (!book) throw new NotFoundException('Book not found.');
    if (!chapter) throw new NotFoundException('Chapter not found.');

    const b: any = book;
    const className = b.classId?.name || 'Class 9';
    const subjectName = b.subjectId?.name || 'Physics';

    const startPage = Math.max(1, Number(chapter.startPdfPage) || 1);
    const endPage = Math.max(
      startPage,
      Number(chapter.endPdfPage) || startPage,
    );

    const chapterPages = await this.pageModel
      .find({
        bookId: b._id,
        pdfPageNumber: { $gte: startPage, $lte: endPage },
      })
      .sort({ pdfPageNumber: 1 })
      .lean();

    const totalTextLen = chapterPages.reduce(
      (sum, p: any) => sum + (p.text || '').trim().length,
      0,
    );
    const needsVisualOcr =
      totalTextLen < Math.max(600, chapterPages.length * 90);

    let chapterPdfSlice: {
      inlineData: { mimeType: string; base64Data: string };
      actualStart: number;
      actualEnd: number;
    } | null = null;

    if (needsVisualOcr && b.pdfUrl) {
      chapterPdfSlice = await this.sliceChapterPdfBase64(
        b.pdfUrl,
        startPage,
        endPage,
      );
    }

    const pageBlocks = chapterPages
      .map(
        (p: any) =>
          `=== PDF_PAGE ${p.pdfPageNumber} (Printed ${p.printedPageNumber ?? p.pdfPageNumber}) ===\n${p.text || '[SCANNED PAGE — READ VISUALLY FROM ATTACHED CHAPTER PDF]'}`,
      )
      .join('\n\n');

    const chapterTextForAi = (pageBlocks || chapter.rawText || '').slice(
      0,
      46000,
    );

    const systemInstruction = `You are an expert Pakistani Textbook Vision OCR & Curriculum Extractor for PaperPilot AI (${className} ${subjectName}).
${
  chapterPdfSlice
    ? `IMPORTANT: The attached PDF contains the EXACT scanned original pages of Chapter ${chapter.number} (from original book PDF page ${chapterPdfSlice.actualStart} to ${chapterPdfSlice.actualEnd}).
Note that page 1 of the attached PDF slice corresponds to original PDF page ${chapterPdfSlice.actualStart}, page 2 corresponds to original PDF page ${chapterPdfSlice.actualStart + 1}, etc.
Visually read EVERY scanned page, heading, definition, formula, diagram, table, worked example, numerical, and exercise question directly from the attached PDF!`
    : 'Read every provided textbook page thoroughly.'
}
CRITICAL MANDATES:
- Break this chapter into EVERY SINGLE major heading / topic that actually appears in the chapter (aim for 6 to 14 distinct topics PLUS an "Exercises & Numericals" topic at the end).
- NEVER collapse the whole chapter into 1 single topic!
- Use clean, natural topic titles (e.g., "Physical and Non-Physical Quantities", "Base and Derived Physical Quantities", "International System of Units", "Scientific Notation", "Measuring Instruments", etc. — without requiring students to memorize section numbers).
- For every topic, extract rich original textbook content, exact definitions, formulas/equations, solved examples, numericals, diagrams/tables, and exercises with accurate original PDF page numbers in [${startPage}, ${endPage}].
- Return STRICT JSON only.`;

    const prompt = `Textbook: "${b.title}" (${className} ${subjectName})
Chapter ${chapter.number}: ${chapter.title}
Original PDF Page Range: ${startPage} to ${endPage}

${
  chapterPdfSlice
    ? 'Visually read the attached scanned Chapter PDF pages carefully (page 1 of attachment = original PDF page ' +
      chapterPdfSlice.actualStart +
      ').'
    : `--- ACTUAL TEXTBOOK CHAPTER PAGES ---\n${chapterTextForAi}\n--- END OF CHAPTER PAGES ---`
}

Return STRICT JSON with EVERY distinct topic in this chapter (6 to 14 topics):
{
  "overview": "2-3 sentence summary grounded strictly in this chapter",
  "topics": [
    {
      "topicName": "Clean Exact Topic Title (e.g. Physical and Non-Physical Quantities)",
      "subtopics": ["Subheading A", "Subheading B"],
      "startPdfPage": ${startPage},
      "endPdfPage": ${Math.min(endPage, startPage + 2)},
      "content": "Detailed textbook concepts, facts, and original wording from these pages (150-300 words)",
      "definitions": [
        { "term": "Exact term", "definition": "Exact textbook definition", "pdfPage": ${startPage} }
      ],
      "formulas": [
        { "name": "Formula name", "formula": "Exact formula/equation & units", "pdfPage": ${startPage} }
      ],
      "examples": ["Worked example from these pages"],
      "numericals": ["Numerical problem from these pages"],
      "exercises": ["Exercise MCQ / Short / Long question from these pages"],
      "diagramsAndTables": ["Important diagram, instrument, or table on these pages"]
    }
  ]
}`;

    const aiExtracted = await this.gemini.generate({
      prompt,
      systemInstruction,
      inlineData: chapterPdfSlice ? chapterPdfSlice.inlineData : null,
      expectJson: true,
      role: 'primary',
    });

    const rawTopics = Array.isArray(aiExtracted?.topics)
      ? aiExtracted.topics
      : [];
    if (rawTopics.length === 0) {
      throw new BadRequestException(
        `No topics could be extracted for Chapter ${chapter.number}: ${chapter.title}.`,
      );
    }

    await this.topicModel.deleteMany({ chapterId: chapter._id });

    const createdTopics: any[] = [];
    for (let idx = 0; idx < rawTopics.length; idx++) {
      const t = rawTopics[idx];
      // Strip leading numbering like "1.1 " so topic names are clean & natural
      const topicName = String(t?.topicName || `Topic ${idx + 1}`)
        .replace(/^\d+(\.\d+)*\s*[:.\-)]?\s*/, '')
        .trim();
      const tStart = Math.max(
        startPage,
        Math.min(endPage, Number(t?.startPdfPage) || startPage),
      );
      const tEnd = Math.max(
        tStart,
        Math.min(endPage, Number(t?.endPdfPage) || tStart),
      );

      const definitions = Array.isArray(t?.definitions)
        ? t.definitions.map((d: any) => ({
            term: String(d?.term || '').trim(),
            definition: String(d?.definition || '').trim(),
            pdfPage: Number(d?.pdfPage) || tStart,
          }))
        : [];
      const formulas = Array.isArray(t?.formulas)
        ? t.formulas.map((f: any) => ({
            name: String(f?.name || '').trim(),
            formula: String(f?.formula || '').trim(),
            pdfPage: Number(f?.pdfPage) || tStart,
          }))
        : [];
      const subtopics = Array.isArray(t?.subtopics)
        ? t.subtopics.map(String)
        : [];
      const examples = Array.isArray(t?.examples) ? t.examples.map(String) : [];
      const numericals = Array.isArray(t?.numericals)
        ? t.numericals.map(String)
        : [];
      const exercises = Array.isArray(t?.exercises)
        ? t.exercises.map(String)
        : [];
      const diagramsAndTables = Array.isArray(t?.diagramsAndTables)
        ? t.diagramsAndTables.map(String)
        : [];
      const content = String(t?.content || '').trim();

      let embedding: number[] = [];
      try {
        const embedInput = [
          `${className} ${subjectName} — Chapter ${chapter.number}: ${chapter.title}`,
          `Topic: ${topicName}`,
          subtopics.length ? `Subtopics: ${subtopics.join(', ')}` : '',
          content,
          definitions.map((d: any) => `${d.term}: ${d.definition}`).join('; '),
          formulas.map((f: any) => `${f.name}: ${f.formula}`).join('; '),
          numericals.join(' | '),
          exercises.join(' | '),
        ]
          .filter(Boolean)
          .join('\n');

        embedding = await this.gemini.embedText(embedInput);
      } catch {
        embedding = [];
      }

      const doc = await this.topicModel.create({
        bookId: b._id,
        chapterId: chapter._id,
        order: idx + 1,
        topicName,
        subtopics,
        startPdfPage: tStart,
        endPdfPage: tEnd,
        content,
        definitions,
        formulas,
        examples,
        numericals,
        exercises,
        diagramsAndTables,
        questionReferences: exercises.slice(0, 10),
        embedding,
      });

      createdTopics.push(doc);
    }

    // Also store OCR'd topic text back onto chapter.rawText & scanned TextbookPage docs so future quiz calls are super fast!
    if (needsVisualOcr && createdTopics.length > 0) {
      const synthesizedOcrText = createdTopics
        .map(
          (t) =>
            `[PDF Pages ${t.startPdfPage}–${t.endPdfPage}] ${t.topicName}\n${t.content}\n${(t.definitions || []).map((d: any) => `${d.term}: ${d.definition}`).join('\n')}\n${(t.formulas || []).map((f: any) => `${f.name}: ${f.formula}`).join('\n')}`,
        )
        .join('\n\n')
        .slice(0, 80000);
      chapter.rawText = synthesizedOcrText;

      for (const t of createdTopics) {
        await this.pageModel.updateMany(
          {
            bookId: b._id,
            pdfPageNumber: { $gte: t.startPdfPage, $lte: t.endPdfPage },
            isScanned: true,
          },
          {
            $set: {
              ocrCompleted: true,
              text: `${t.topicName}\n${t.content}`.slice(0, 8000),
            },
          },
        );
      }
    }

    chapter.overview =
      typeof aiExtracted?.overview === 'string' && aiExtracted.overview.trim()
        ? aiExtracted.overview.trim()
        : chapter.overview;
    chapter.topics = createdTopics.map((t) => t.topicName);
    chapter.importantTopics = createdTopics.slice(0, 6).map((t) => t.topicName);
    chapter.topicsExtracted = true;
    await chapter.save();

    const allBookChapters = await this.chapterModel
      .find({ bookId: b._id })
      .select('topicsExtracted')
      .lean();
    const doneCount = allBookChapters.filter(
      (c: any) => c.topicsExtracted,
    ).length;
    const totalCount = Math.max(1, allBookChapters.length);
    const allDone = doneCount >= totalCount;
    const progress = allDone
      ? 100
      : Math.min(95, 45 + Math.round((doneCount / totalCount) * 50));

    await this.updateBookStatus(
      b._id,
      allDone ? 'COMPLETED' : 'GENERATING_EMBEDDINGS',
      progress,
      allDone
        ? `All ${totalCount} chapters, topics, and embeddings processed successfully!`
        : `Processed ${doneCount} of ${totalCount} chapters...`,
      allDone
        ? {
            embeddingsReady: true,
            processedAt: new Date(),
            extractionStatus: 'EXTRACTED',
            extractionError: '',
          }
        : {},
    );

    return {
      ok: true,
      ocrUsed: Boolean(chapterPdfSlice),
      chapterId: chapter._id.toString(),
      chapterNumber: chapter.number,
      chapterTitle: chapter.title,
      topicsCount: createdTopics.length,
      embeddingsGenerated: createdTopics.filter((t) => t.embedding?.length > 0)
        .length,
      bookProcessingStatus: allDone ? 'COMPLETED' : 'GENERATING_EMBEDDINGS',
      bookProcessingProgress: progress,
      topics: createdTopics.map((t) => ({
        id: t._id.toString(),
        topicName: t.topicName,
        subtopics: t.subtopics,
        startPdfPage: t.startPdfPage,
        endPdfPage: t.endPdfPage,
      })),
    };
  }

  async updateChapterPageRange(
    chapterId: string,
    body: {
      title?: string;
      startPdfPage: number;
      endPdfPage: number;
      printedStartPage?: number;
      printedEndPage?: number;
    },
  ): Promise<any> {
    if (!Types.ObjectId.isValid(chapterId)) {
      throw new BadRequestException('Invalid chapter ID.');
    }

    const chapter = await this.chapterModel.findById(chapterId);
    if (!chapter) throw new NotFoundException('Chapter not found.');

    const startPdf = Math.max(1, Number(body.startPdfPage));
    const endPdf = Math.max(startPdf, Number(body.endPdfPage));
    const printedStart = Number(body.printedStartPage) || startPdf;
    const printedEnd = Number(body.printedEndPage) || endPdf;

    if (body.title?.trim()) {
      chapter.title = body.title.trim();
    }
    chapter.startPdfPage = startPdf;
    chapter.endPdfPage = endPdf;
    chapter.printedStartPage = printedStart;
    chapter.printedEndPage = printedEnd;
    chapter.totalChapterPages = Math.max(1, endPdf - startPdf + 1);
    chapter.pageRange = `PDF p.${startPdf}–${endPdf} (Book p.${printedStart}–${printedEnd})`;
    chapter.pageRangeVerified = true;

    if (chapter.bookId) {
      const pages = await this.pageModel
        .find({
          bookId: chapter.bookId,
          pdfPageNumber: { $gte: startPdf, $lte: endPdf },
        })
        .sort({ pdfPageNumber: 1 })
        .lean();

      chapter.rawText = pages
        .map((p: any) => `[PDF Page ${p.pdfPageNumber}]\n${p.text}`)
        .join('\n\n')
        .slice(0, 80000);

      await this.pageModel.updateMany(
        {
          bookId: chapter.bookId,
          pdfPageNumber: { $gte: startPdf, $lte: endPdf },
        },
        { $set: { chapterId: chapter._id } },
      );
    }

    await chapter.save();

    return {
      ok: true,
      message:
        'Chapter page range updated successfully. Re-extract topics if needed.',
      chapter: {
        id: chapter._id.toString(),
        number: chapter.number,
        title: chapter.title,
        startPdfPage: chapter.startPdfPage,
        endPdfPage: chapter.endPdfPage,
        printedStartPage: chapter.printedStartPage,
        printedEndPage: chapter.printedEndPage,
        totalChapterPages: chapter.totalChapterPages,
        pageRangeVerified: chapter.pageRangeVerified,
      },
    };
  }

  async getAdminBookProcessingStatus(bookId: string): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }

    const book: any = await this.bookModel
      .findById(bookId)
      .populate('classId', 'name')
      .populate('subjectId', 'name')
      .lean();
    if (!book) throw new NotFoundException('Book not found.');

    const [chapters, topicCounts] = await Promise.all([
      this.chapterModel.find({ bookId: book._id }).sort({ number: 1 }).lean(),
      this.topicModel.aggregate([
        { $match: { bookId: book._id } },
        { $group: { _id: '$chapterId', count: { $sum: 1 } } },
      ]),
    ]);

    const countMap = new Map<string, number>();
    for (const tc of topicCounts) {
      countMap.set(String(tc._id), tc.count);
    }

    return {
      book: {
        id: book._id.toString(),
        title: book.title,
        className: book.classId?.name || '',
        subjectName: book.subjectId?.name || '',
        totalPages: book.totalPages || 0,
        totalChapters: chapters.length,
        processingStatus: book.processingStatus || 'UPLOADED',
        processingProgress: book.processingProgress || 0,
        processingMessage: book.processingMessage || '',
        extractionError: book.extractionError || '',
        embeddingsReady: Boolean(book.embeddingsReady),
        processedAt: book.processedAt || null,
      },
      chapters: chapters.map((ch: any) => ({
        id: ch._id.toString(),
        number: ch.number,
        title: ch.title,
        startPdfPage: ch.startPdfPage || 0,
        endPdfPage: ch.endPdfPage || 0,
        printedStartPage: ch.printedStartPage || 0,
        printedEndPage: ch.printedEndPage || 0,
        totalChapterPages: ch.totalChapterPages || 0,
        pageRangeVerified: Boolean(ch.pageRangeVerified),
        topicsExtracted: Boolean(ch.topicsExtracted),
        topicsCount: countMap.get(ch._id.toString()) || 0,
      })),
    };
  }

  async getStudentCatalog(userId: string): Promise<any> {
    const [books, profile, topicBookCounts] = await Promise.all([
      this.bookModel
        .find({ isPublished: true })
        .populate('classId', 'name order subtitle')
        .populate('subjectId', 'name description')
        .sort({ createdAt: -1 })
        .lean(),
      this.profileModel.findOne({ userId }).lean(),
      this.topicModel.aggregate([
        { $group: { _id: '$bookId', count: { $sum: 1 } } },
      ]),
    ]);

    const topicCountByBook = new Map<string, number>();
    for (const row of topicBookCounts) {
      topicCountByBook.set(String(row._id), row.count);
    }

    const classMap = new Map<
      string,
      {
        classId: string;
        className: string;
        order: number;
        subjects: Map<string, any>;
      }
    >();

    const baseClasses = await this.classModel
      .find({ isActive: true, name: { $in: ['Class 9', 'Class 10'] } })
      .sort({ order: 1 })
      .lean();

    for (const c of baseClasses as any[]) {
      classMap.set(c.name, {
        classId: c._id.toString(),
        className: c.name,
        order: c.order || 1,
        subjects: new Map(),
      });
    }

    for (const b of books as any[]) {
      const clsName = b.classId?.name;
      const subjName = b.subjectId?.name;
      if (!clsName || !subjName) continue;

      if (!classMap.has(clsName)) {
        classMap.set(clsName, {
          classId: b.classId._id.toString(),
          className: clsName,
          order: b.classId.order || 99,
          subjects: new Map(),
        });
      }

      const clsEntry = classMap.get(clsName)!;
      const hasExtractedTopics =
        (topicCountByBook.get(b._id.toString()) || 0) > 0;
      const isReady = b.processingStatus === 'COMPLETED' || hasExtractedTopics;

      const existing = clsEntry.subjects.get(subjName);
      if (!existing || (isReady && !existing.isReadyForQuiz)) {
        clsEntry.subjects.set(subjName, {
          subjectId: b.subjectId._id.toString(),
          subjectName: subjName,
          bookId: b._id.toString(),
          bookTitle: b.title,
          totalPages: b.totalPages || 0,
          totalChapters: b.totalChapters || 0,
          processingStatus: b.processingStatus || 'UPLOADED',
          processingProgress: b.processingProgress || 0,
          isReadyForQuiz: isReady,
        });
      }
    }

    const classes = Array.from(classMap.values())
      .sort((a, b) => a.order - b.order)
      .map((c) => ({
        classId: c.classId,
        className: c.className,
        subjects: Array.from(c.subjects.values()).sort((a, b) =>
          a.subjectName.localeCompare(b.subjectName),
        ),
      }));

    return {
      defaultClassName: profile?.className || 'Class 9',
      classes,
      aiModels: this.gemini.getModelConfig(),
    };
  }

  async getBookChaptersForStudent(bookId: string): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }

    const book: any = await this.bookModel
      .findOne({ _id: bookId, isPublished: true })
      .populate('classId', 'name')
      .populate('subjectId', 'name')
      .lean();
    if (!book) throw new NotFoundException('Uploaded textbook not found.');

    const chapters = await this.chapterModel
      .find({ bookId: book._id, startPdfPage: { $gt: 0 } })
      .sort({ number: 1 })
      .lean();

    const topicCounts = await this.topicModel.aggregate([
      { $match: { bookId: book._id } },
      { $group: { _id: '$chapterId', count: { $sum: 1 } } },
    ]);
    const countMap = new Map<string, number>();
    let totalTopicsInBook = 0;
    for (const tc of topicCounts) {
      countMap.set(String(tc._id), tc.count);
      totalTopicsInBook += tc.count;
    }

    return {
      book: {
        id: book._id.toString(),
        title: book.title,
        className: book.classId?.name || '',
        subjectName: book.subjectId?.name || '',
        totalPages: book.totalPages || 0,
        processingStatus: book.processingStatus || 'UPLOADED',
        processingProgress: book.processingProgress || 0,
        processingMessage: book.processingMessage || '',
        isReadyForQuiz:
          book.processingStatus === 'COMPLETED' || totalTopicsInBook > 0,
      },
      chapters: chapters.map((ch: any) => ({
        id: ch._id.toString(),
        number: ch.number,
        title: ch.title,
        overview: ch.overview || '',
        startPdfPage: ch.startPdfPage || 1,
        endPdfPage: ch.endPdfPage || ch.startPdfPage || 1,
        printedStartPage: ch.printedStartPage || ch.startPdfPage || 1,
        printedEndPage: ch.printedEndPage || ch.endPdfPage || 1,
        totalChapterPages:
          ch.totalChapterPages ||
          Math.max(1, (ch.endPdfPage || 1) - (ch.startPdfPage || 1) + 1),
        topicsCount: countMap.get(ch._id.toString()) || 0,
        topicsExtracted:
          Boolean(ch.topicsExtracted) ||
          (countMap.get(ch._id.toString()) || 0) > 0,
      })),
    };
  }

  async getChapterDetailsForStudent(
    userId: string,
    bookId: string,
    chapterId: string,
  ): Promise<any> {
    if (!Types.ObjectId.isValid(bookId) || !Types.ObjectId.isValid(chapterId)) {
      throw new BadRequestException('Invalid bookId or chapterId.');
    }

    const [book, chapter, topics, previousAttempts] = await Promise.all([
      this.bookModel
        .findOne({ _id: bookId, isPublished: true })
        .populate('classId', 'name')
        .populate('subjectId', 'name')
        .lean(),
      this.chapterModel.findById(chapterId).lean(),
      this.topicModel
        .find({ chapterId: new Types.ObjectId(chapterId) })
        .sort({ order: 1 })
        .select('-embedding')
        .lean(),
      this.quizModel
        .find({
          userId: new Types.ObjectId(userId),
          chapterId: new Types.ObjectId(chapterId),
        })
        .sort({ createdAt: -1 })
        .limit(8)
        .lean(),
    ]);

    if (!book) throw new NotFoundException('Textbook not found.');
    if (!chapter) throw new NotFoundException('Chapter not found.');

    const b: any = book;
    const ch: any = chapter;
    const chapterReady = topics.length > 0 || (ch.startPdfPage || 0) > 0;

    return {
      book: {
        id: b._id.toString(),
        title: b.title,
        className: b.classId?.name || '',
        subjectName: b.subjectId?.name || '',
        totalPages: b.totalPages || 0,
        processingStatus: b.processingStatus || 'UPLOADED',
        isReadyForQuiz: b.processingStatus === 'COMPLETED' || chapterReady,
      },
      chapter: {
        id: ch._id.toString(),
        number: ch.number,
        title: ch.title,
        overview: ch.overview || '',
        startPdfPage: ch.startPdfPage || 1,
        endPdfPage: ch.endPdfPage || ch.startPdfPage || 1,
        printedStartPage: ch.printedStartPage || ch.startPdfPage || 1,
        printedEndPage: ch.printedEndPage || ch.endPdfPage || 1,
        totalChapterPages:
          ch.totalChapterPages ||
          Math.max(1, (ch.endPdfPage || 1) - (ch.startPdfPage || 1) + 1),
        isReadyForQuiz: chapterReady,
      },
      topics: topics.map((t: any) => ({
        id: t._id.toString(),
        order: t.order,
        topicName: t.topicName,
        subtopics: t.subtopics || [],
        startPdfPage: t.startPdfPage || ch.startPdfPage || 1,
        endPdfPage: t.endPdfPage || ch.endPdfPage || 1,
        definitionsCount: (t.definitions || []).length,
        formulasCount: (t.formulas || []).length,
        examplesCount: (t.examples || []).length,
        numericalsCount: (t.numericals || []).length,
        exercisesCount: (t.exercises || []).length,
      })),
      previousAttempts: previousAttempts.map((a: any) => ({
        id: a._id.toString(),
        percentage: a.percentage,
        score: a.score,
        totalQuestions: a.totalQuestions,
        difficulty: a.difficulty,
        topic: a.topic,
        customPrompt: a.customPrompt || '',
        createdAt: a.createdAt,
      })),
    };
  }

  async getBookPdfUrl(
    bookId: string,
  ): Promise<{ pdfUrl: string; title: string }> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }
    const book: any = await this.bookModel
      .findOne({ _id: bookId, isPublished: true })
      .select('pdfUrl title')
      .lean();
    if (!book || !book.pdfUrl) {
      throw new NotFoundException('Textbook PDF not found.');
    }
    return { pdfUrl: book.pdfUrl, title: book.title || 'textbook.pdf' };
  }

  // ============================================================================
  // RAG + MULTIMODAL SCANNED-PDF QUIZ GENERATOR (NO NUMBERING REQUIRED!)
  // ============================================================================
  async generateTextbookQuiz(
    userId: string,
    body: {
      bookId: string;
      chapterId: string;
      selectedTopicIds?: string[];
      selectAllTopics?: boolean;
      customPrompt?: string;
      difficulty?: 'Easy' | 'Medium' | 'Hard';
      questionCount?: number;
      useAdvancedReasoning?: boolean;
    },
  ): Promise<any> {
    if (
      !Types.ObjectId.isValid(body?.bookId) ||
      !Types.ObjectId.isValid(body?.chapterId)
    ) {
      throw new BadRequestException(
        'Please select a valid uploaded textbook and chapter.',
      );
    }

    const [book, chapter, allChapterTopics, recentAttempts] = await Promise.all(
      [
        this.bookModel
          .findById(body.bookId)
          .populate('classId', 'name')
          .populate('subjectId', 'name')
          .lean(),
        this.chapterModel.findById(body.chapterId).lean(),
        this.topicModel
          .find({ chapterId: new Types.ObjectId(body.chapterId) })
          .sort({ order: 1 })
          .lean(),
        this.quizModel
          .find({
            userId: new Types.ObjectId(userId),
            chapterId: new Types.ObjectId(body.chapterId),
          })
          .sort({ createdAt: -1 })
          .limit(5)
          .lean(),
      ],
    );

    if (!book) throw new NotFoundException('Uploaded textbook not found.');
    if (!chapter) throw new NotFoundException('Chapter not found.');

    const b: any = book;
    const ch: any = chapter;

    const minPage = Math.max(1, Number(ch.startPdfPage) || 1);
    const maxPage = Math.max(minPage, Number(ch.endPdfPage) || minPage);

    const className = b.classId?.name || 'Class 9';
    const subjectName = b.subjectId?.name || 'Physics';
    const difficulty: 'Easy' | 'Medium' | 'Hard' =
      body.difficulty === 'Easy' || body.difficulty === 'Hard'
        ? body.difficulty
        : 'Medium';
    const allowedCounts = [5, 10, 15, 20];
    const requestedCount = Number(body.questionCount) || 10;
    const questionCount = allowedCounts.includes(requestedCount)
      ? requestedCount
      : Math.max(5, Math.min(20, requestedCount));

    const customPrompt = String(body.customPrompt || '').trim();
    const selectedIds = Array.isArray(body.selectedTopicIds)
      ? body.selectedTopicIds.map(String)
      : [];

    // 1. Gather explicitly selected topics
    let matchedTopics: any[] = [];
    if (body.selectAllTopics) {
      matchedTopics = [...allChapterTopics];
    } else if (selectedIds.length > 0) {
      matchedTopics = allChapterTopics.filter((t: any) =>
        selectedIds.includes(t._id.toString()),
      );
    }

    // 2. Match custom prompt against extracted topics (no numbering required, typo-tolerant!)
    let promptMatchedTopics: any[] = [];
    if (customPrompt && allChapterTopics.length > 0) {
      const promptNorm = this.normalizeText(customPrompt);
      const promptWords = promptNorm.split(' ').filter((w) => w.length >= 4);

      for (const t of allChapterTopics as any[]) {
        const combinedTopicText = this.normalizeText(
          `${t.topicName} ${(t.subtopics || []).join(' ')} ${(t.content || '').slice(0, 500)}`,
        );
        const topicWords = combinedTopicText
          .split(' ')
          .filter((w) => w.length >= 4);

        const fuzzyHits = topicWords.filter((tw) =>
          promptWords.some((pw) => this.isFuzzyWordMatch(tw, pw)),
        );

        if (fuzzyHits.length >= 2) {
          promptMatchedTopics.push(t);
        }
      }

      // Semantic embedding retrieval via gemini-embedding-2
      const topicsWithVectors = allChapterTopics.filter(
        (t: any) => Array.isArray(t.embedding) && t.embedding.length > 0,
      );
      if (topicsWithVectors.length > 0) {
        try {
          const queryVec = await this.gemini.embedText(customPrompt);
          if (queryVec.length > 0) {
            const scored = topicsWithVectors
              .map((t: any) => ({
                topic: t,
                score: this.cosineSimilarity(queryVec, t.embedding),
              }))
              .sort((a, b) => b.score - a.score);

            for (const s of scored) {
              if (
                s.score >= 0.48 &&
                !promptMatchedTopics.some(
                  (m) => m._id.toString() === s.topic._id.toString(),
                )
              ) {
                promptMatchedTopics.push(s.topic);
              }
            }
          }
        } catch {
          // ignore embedding network glitch
        }
      }
    }

    const mergedMap = new Map<string, any>();
    for (const t of [...matchedTopics, ...promptMatchedTopics]) {
      mergedMap.set(t._id.toString(), t);
    }
    let finalTopics = Array.from(mergedMap.values());
    if (finalTopics.length === 0) {
      finalTopics = [...allChapterTopics];
    }

    // 3. Retrieve original TextbookPage texts for the chapter
    const targetPageNums = new Set<number>();
    if (customPrompt) {
      // Include ALL chapter pages when custom prompt is used so any subtopic without numbering is found!
      for (let p = minPage; p <= maxPage; p++) {
        targetPageNums.add(p);
      }
    } else {
      for (const t of finalTopics) {
        const s = Math.max(minPage, t.startPdfPage || minPage);
        const e = Math.min(maxPage, t.endPdfPage || s);
        for (let p = s; p <= e; p++) targetPageNums.add(p);
      }
      if (targetPageNums.size === 0) {
        for (let p = minPage; p <= maxPage; p++) targetPageNums.add(p);
      }
    }

    const retrievedPages = await this.pageModel
      .find({
        bookId: b._id,
        pdfPageNumber: {
          $in: Array.from(targetPageNums).sort((x, y) => x - y),
        },
      })
      .sort({ pdfPageNumber: 1 })
      .lean();

    const extractedTextLen =
      retrievedPages.reduce(
        (sum, p: any) => sum + (p.text || '').trim().length,
        0,
      ) +
      finalTopics.reduce(
        (sum, t: any) => sum + (t.content || '').trim().length,
        0,
      );

    // CRITICAL FOR SCANNED PDFs (like PCTB Physics 9):
    // If extracted text is sparse/blank, slice the ACTUAL chapter PDF pages and pass directly to Gemini Multimodal!
    let chapterPdfSlice: {
      inlineData: { mimeType: string; base64Data: string };
      actualStart: number;
      actualEnd: number;
    } | null = null;

    if (extractedTextLen < 800 && b.pdfUrl) {
      chapterPdfSlice = await this.sliceChapterPdfBase64(
        b.pdfUrl,
        minPage,
        maxPage,
      );
    }

    const previousQuestionTexts: string[] = [];
    for (const att of recentAttempts as any[]) {
      for (const q of att.questions || []) {
        if (q?.question) {
          previousQuestionTexts.push(String(q.question).trim());
        }
      }
    }

    const structuredTopicsBlock = finalTopics
      .map((t: any) => {
        const lines = [
          `### TOPIC: ${t.topicName} (PDF Pages ${t.startPdfPage}–${t.endPdfPage})`,
          t.subtopics?.length ? `Subtopics: ${t.subtopics.join(', ')}` : '',
          t.content ? `Textbook Content: ${t.content}` : '',
          t.definitions?.length
            ? `Definitions:\n${t.definitions.map((d: any) => `- ${d.term}: ${d.definition} (p.${d.pdfPage || t.startPdfPage})`).join('\n')}`
            : '',
          t.formulas?.length
            ? `Formulas:\n${t.formulas.map((f: any) => `- ${f.name}: ${f.formula} (p.${f.pdfPage || t.startPdfPage})`).join('\n')}`
            : '',
          t.examples?.length
            ? `Solved Examples:\n- ${t.examples.join('\n- ')}`
            : '',
          t.numericals?.length
            ? `Numericals:\n- ${t.numericals.join('\n- ')}`
            : '',
          t.exercises?.length
            ? `Exercises:\n- ${t.exercises.join('\n- ')}`
            : '',
          t.diagramsAndTables?.length
            ? `Diagrams & Tables:\n- ${t.diagramsAndTables.join('\n- ')}`
            : '',
        ];
        return lines.filter(Boolean).join('\n');
      })
      .join('\n\n');

    const rawPagesBlock = retrievedPages
      .filter((p: any) => (p.text || '').trim().length > 0)
      .map((p: any) => `[ORIGINAL PDF PAGE ${p.pdfPageNumber}]\n${p.text}`)
      .join('\n\n')
      .slice(0, 26000);

    const difficultyRubric =
      difficulty === 'Easy'
        ? 'EASY: Focus on basic textbook definitions, fundamental concepts, units, simple factual recall, and straightforward textbook MCQs.'
        : difficulty === 'Hard'
        ? 'HARD: Focus on advanced conceptual reasoning, challenging multi-step numerical problems, formula manipulation, application-based scenarios, and synthesis across selected topics.'
        : 'MEDIUM: Focus on conceptual understanding, application-based questions, standard formulas, worked examples, and moderate numerical problems from the textbook.';

    const systemInstruction = `You are PaperPilot AI's Textbook-Grounded Quiz Engine for Pakistani Board Students (${className} ${subjectName}).
${
  chapterPdfSlice
    ? `IMPORTANT MULTIMODAL SOURCE: The attached PDF contains the ACTUAL original scanned textbook pages of Chapter ${ch.number}: ${ch.title} (original PDF pages ${chapterPdfSlice.actualStart} to ${chapterPdfSlice.actualEnd}, where page 1 of the attached PDF = original PDF page ${chapterPdfSlice.actualStart}). Read the attached textbook pages visually to find EVERY topic, heading, definition, formula, diagram, example, numerical, and exercise!`
    : ''
}
ABSOLUTE RULES:
1. Generate EVERY SINGLE question STRICTLY from Chapter ${ch.number}: ${ch.title} in the provided uploaded textbook (${chapterPdfSlice ? 'attached original chapter PDF pages + ' : ''}extracted content).
2. The student does NOT need to type section numbers (like 1.1 or 1.2) and may have minor spelling typos (like "physocal" instead of "physical"). Match their Custom AI Prompt intelligently to the exact matching topic/subheading inside this chapter!
3. ONLY set "topicNotFound": true if the student explicitly asked for a topic that genuinely DOES NOT APPEAR ANYWHERE inside Chapter ${ch.number}: ${ch.title} (for example asking for "Thermodynamics" inside a "Physical Quantities" chapter). If you set "topicNotFound": true, list the actual topics present in Chapter ${ch.number} in "suggestedTopics".
4. For every question, set "topic" to the clean, human-readable textbook topic name (without numbering, e.g., "Physical and Non-Physical Quantities") and set "sourcePdfPage" to the exact integer original PDF page number within [${minPage}, ${maxPage}].
5. Avoid repeating previously attempted questions.
6. Every MCQ must have EXACTLY 4 distinct options, 1 unambiguous correct answer matching options[correctIndex], and a short textbook-grounded explanation.
7. Return STRICT JSON only.`;

    const prompt = `CONTEXT:
- Class: ${className}
- Subject: ${subjectName}
- Textbook: ${b.title}
- Chapter ${ch.number}: ${ch.title} (Original PDF Pages ${minPage}–${maxPage})
- Selected Topics: ${finalTopics.map((t: any) => t.topicName).join(', ') || ch.title}
- Student Custom Prompt: ${customPrompt || 'Generate a balanced textbook quiz covering the selected topics.'}
- Difficulty: ${difficulty} (${difficultyRubric})
- Exact Question Count Required: ${questionCount}

${previousQuestionTexts.length > 0 ? `DO NOT REPEAT THESE PREVIOUSLY ASKED QUESTIONS:\n- ${previousQuestionTexts.slice(0, 25).join('\n- ')}\n` : ''}

${structuredTopicsBlock ? `--- EXTRACTED TEXTBOOK TOPICS ---\n${structuredTopicsBlock.slice(0, 18000)}\n` : ''}
${rawPagesBlock ? `--- EXTRACTED PAGE TEXT ---\n${rawPagesBlock}\n` : ''}
${chapterPdfSlice ? '--- ATTACHED ORIGINAL SCANNED CHAPTER PDF: READ DIRECTLY FROM THE PDF PAGES ---' : ''}

Return STRICT JSON:
{
  "topicNotFound": false,
  "topicNotFoundMessage": "",
  "suggestedTopics": [],
  "questions": [
    {
      "question": "Textbook-grounded question text",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "correctAnswer": "Exact matching text of the correct option",
      "explanation": "Short textbook explanation referencing exact concept/formula",
      "topic": "Clean topic name from this chapter (no numbering)",
      "chapter": "${ch.title}",
      "sourcePdfPage": ${minPage},
      "difficulty": "${difficulty}"
    }
  ]
}`;

    const aiRole =
      body.useAdvancedReasoning || difficulty === 'Hard'
        ? 'reasoning'
        : 'primary';

    const generated = await this.gemini.generate({
      prompt,
      systemInstruction,
      inlineData: chapterPdfSlice ? chapterPdfSlice.inlineData : null,
      expectJson: true,
      role: aiRole,
    });

    if (generated?.topicNotFound) {
      const suggested =
        allChapterTopics.length > 1
          ? allChapterTopics.map((t: any) => ({
              id: t._id.toString(),
              topicName: t.topicName,
              startPdfPage: t.startPdfPage,
              endPdfPage: t.endPdfPage,
            }))
          : (Array.isArray(generated?.suggestedTopics)
              ? generated.suggestedTopics
              : []
            ).map((name: any, idx: number) => ({
              id: `sug-${idx}`,
              topicName: String(name),
              startPdfPage: minPage,
              endPdfPage: maxPage,
            }));

      return {
        ok: false,
        topicNotFound: true,
        message:
          generated?.topicNotFoundMessage ||
          `The requested topic ("${customPrompt}") was not found in Chapter ${ch.number}: ${ch.title}. Please choose from the actual topics in this chapter:`,
        suggestedTopics: suggested,
      };
    }

    const rawQuestions = Array.isArray(generated?.questions)
      ? generated.questions
      : [];

    const validatedQuestions = rawQuestions
      .map((q: any, idx: number) => {
        const questionText = String(q?.question || '').trim();
        const options = Array.isArray(q?.options)
          ? q.options
              .map((o: any) => String(o || '').trim())
              .filter(Boolean)
              .slice(0, 4)
          : [];
        if (!questionText || options.length !== 4) return null;

        let correctIndex = Number(q?.correctIndex);
        if (
          !Number.isInteger(correctIndex) ||
          correctIndex < 0 ||
          correctIndex > 3
        ) {
          const matchIdx = options.findIndex(
            (o) =>
              o.toLowerCase() ===
              String(q?.correctAnswer || '').trim().toLowerCase(),
          );
          correctIndex = matchIdx >= 0 ? matchIdx : 0;
        }

        const exactCorrectAnswer = options[correctIndex];
        const cleanTopic =
          String(q?.topic || '')
            .replace(/^\d+(\.\d+)*\s*[:.\-)]?\s*/, '')
            .trim() ||
          finalTopics[idx % Math.max(1, finalTopics.length)]?.topicName ||
          ch.title;

        let srcPage = Number(q?.sourcePdfPage);
        if (
          !Number.isInteger(srcPage) ||
          srcPage < minPage ||
          srcPage > maxPage
        ) {
          srcPage = minPage;
        }

        return {
          id: idx + 1,
          question: questionText,
          options,
          correctIndex,
          correctAnswer: exactCorrectAnswer,
          explanation:
            String(q?.explanation || '').trim() ||
            `Grounded in ${ch.title} (PDF Page ${srcPage}).`,
          topic: cleanTopic,
          chapter: ch.title,
          sourcePdfPage: srcPage,
          difficulty,
        };
      })
      .filter(Boolean)
      .slice(0, questionCount);

    if (validatedQuestions.length === 0) {
      throw new BadRequestException(
        'AI could not generate valid textbook MCQs for this selection. Please try again.',
      );
    }

    return {
      ok: true,
      quiz: {
        bookId: b._id.toString(),
        bookTitle: b.title,
        className,
        subject: subjectName,
        chapterId: ch._id.toString(),
        chapterNumber: ch.number,
        chapter: ch.title,
        startPdfPage: minPage,
        endPdfPage: maxPage,
        selectedTopics: Array.from(
          new Set(validatedQuestions.map((q: any) => q.topic)),
        ),
        customPrompt,
        difficulty,
        totalQuestions: validatedQuestions.length,
        questions: validatedQuestions,
      },
    };
  }

  private async findMatchingLectures(params: {
    className: string;
    subject: string;
    chapterId?: string;
    chapterNumber?: number;
    chapterTitle?: string;
    weakTopics: string[];
  }): Promise<any[]> {
    const classNorm = this.normalizeText(params.className);
    const subjNorm = this.normalizeText(params.subject);
    const weakNorms = params.weakTopics.map((t) => this.normalizeText(t));

    const [playlists, recordedLectures] = await Promise.all([
      this.playlistModel
        .find({ isActive: { $ne: false }, isSystemMarker: { $ne: true } })
        .lean(),
      this.lectureModel
        .find({ isPublished: true })
        .populate('classId', 'name')
        .populate('subjectId', 'name')
        .populate('chapterId', 'number title')
        .lean(),
    ]);

    const matches: any[] = [];
    const seenUrls = new Set<string>();

    for (const pl of playlists as any[]) {
      const pClass = this.normalizeText(pl.className);
      const pSubj = this.normalizeText(pl.subjectName);
      if (pClass !== classNorm || pSubj !== subjNorm) continue;

      const url = pl.youtubeUrl || pl.playlistUrl || '';
      if (!url || seenUrls.has(url)) continue;

      const sameChapterId =
        params.chapterId &&
        pl.chapterId &&
        String(pl.chapterId) === String(params.chapterId);
      const sameChapterNum =
        params.chapterNumber &&
        Number(pl.chapterNumber) === Number(params.chapterNumber);
      const titleNorm = this.normalizeText(
        `${pl.lectureTitle || ''} ${pl.playlistTitle || ''} ${pl.chapterName || ''}`,
      );
      const matchedWeakTopic =
        params.weakTopics.find((wt, i) => {
          const words = weakNorms[i].split(' ').filter((w) => w.length >= 4);
          return (
            titleNorm.includes(weakNorms[i]) ||
            (words.length > 0 && words.some((w) => titleNorm.includes(w)))
          );
        }) || '';

      const isChapterMatch =
        sameChapterId ||
        sameChapterNum ||
        (params.chapterTitle &&
          titleNorm.includes(this.normalizeText(params.chapterTitle)));

      if (
        pl.linkType === 'chapter_wise' &&
        (matchedWeakTopic || isChapterMatch)
      ) {
        seenUrls.add(url);
        matches.push({
          id: pl._id.toString(),
          source: 'playlist',
          linkType: 'chapter_wise',
          title: pl.lectureTitle || pl.playlistTitle,
          chapterName: pl.chapterName || params.chapterTitle || '',
          matchedTopic:
            matchedWeakTopic ||
            params.weakTopics[0] ||
            params.chapterTitle ||
            '',
          youtubeUrl: url,
          priority: matchedWeakTopic ? 1 : 2,
        });
      } else if (pl.linkType === 'complete_playlist') {
        seenUrls.add(url);
        matches.push({
          id: pl._id.toString(),
          source: 'playlist',
          linkType: 'complete_playlist',
          title:
            pl.playlistTitle ||
            `${params.className} ${params.subject} Complete Playlist`,
          chapterName: params.chapterTitle || '',
          matchedTopic: params.weakTopics[0] || params.chapterTitle || '',
          youtubeUrl: url,
          priority: 3,
        });
      }
    }

    for (const lec of recordedLectures as any[]) {
      const lClass = this.normalizeText(lec.classId?.name);
      const lSubj = this.normalizeText(lec.subjectId?.name);
      if (lClass !== classNorm || lSubj !== subjNorm) continue;

      const url = lec.youtubeUrl || lec.videoUrl || lec.playlistUrl || '';
      if (!url || seenUrls.has(url)) continue;

      const sameChapter =
        (params.chapterId &&
          lec.chapterId?._id?.toString() === String(params.chapterId)) ||
        (params.chapterNumber &&
          Number(lec.chapterId?.number) === Number(params.chapterNumber));

      const lecText = this.normalizeText(
        `${lec.title || ''} ${lec.topic || ''} ${lec.chapterId?.title || ''}`,
      );
      const matchedWeakTopic =
        params.weakTopics.find((wt, i) => {
          const words = weakNorms[i].split(' ').filter((w) => w.length >= 4);
          return (
            lecText.includes(weakNorms[i]) ||
            (words.length > 0 && words.some((w) => lecText.includes(w)))
          );
        }) || '';

      if (sameChapter || matchedWeakTopic) {
        seenUrls.add(url);
        matches.push({
          id: lec._id.toString(),
          source: 'recorded_lecture',
          linkType: 'chapter_wise',
          title: lec.title,
          chapterName: lec.chapterId?.title || params.chapterTitle || '',
          matchedTopic:
            matchedWeakTopic || lec.topic || params.weakTopics[0] || '',
          youtubeUrl: url,
          duration: lec.duration || '',
          priority: matchedWeakTopic ? 1 : 2,
        });
      }
    }

    return matches.sort((a, b) => a.priority - b.priority).slice(0, 6);
  }

  async submitTextbookQuiz(
    userId: string,
    body: {
      bookId: string;
      chapterId: string;
      className: string;
      subject: string;
      chapterNumber?: number;
      chapter: string;
      customPrompt?: string;
      difficulty: string;
      questions: any[];
      answers: Record<string, any>;
      timeTakenSeconds?: number;
    },
  ): Promise<any> {
    const questions = Array.isArray(body?.questions) ? body.questions : [];
    if (questions.length === 0) {
      throw new BadRequestException(
        'Quiz questions are required to calculate results.',
      );
    }

    const answers: Record<string, any> = body.answers || {};
    let correctCount = 0;
    let incorrectCount = 0;
    let unansweredCount = 0;

    const topicStats = new Map<
      string,
      {
        topic: string;
        total: number;
        correct: number;
        incorrect: number;
        unanswered: number;
      }
    >();

    const evaluatedQuestions = questions.map((q: any, idx: number) => {
      const rawAns: any = answers[idx] ?? answers[String(idx)] ?? answers[q.id];
      const selectedIndex =
        rawAns !== undefined &&
        rawAns !== null &&
        String(rawAns).trim() !== ''
          ? Number(rawAns)
          : null;
      const correctIndex = Number(q.correctIndex);
      const isUnanswered = selectedIndex === null || Number.isNaN(selectedIndex);
      const isCorrect = !isUnanswered && selectedIndex === correctIndex;

      if (isUnanswered) unansweredCount += 1;
      else if (isCorrect) correctCount += 1;
      else incorrectCount += 1;

      const topicName = String(q.topic || body.chapter || 'General').trim();
      const entry = topicStats.get(topicName) || {
        topic: topicName,
        total: 0,
        correct: 0,
        incorrect: 0,
        unanswered: 0,
      };
      entry.total += 1;
      if (isUnanswered) entry.unanswered += 1;
      else if (isCorrect) entry.correct += 1;
      else entry.incorrect += 1;
      topicStats.set(topicName, entry);

      return {
        ...q,
        selectedIndex,
        isUnanswered,
        isCorrect,
      };
    });

    const totalQuestions = evaluatedQuestions.length;
    const percentage = Math.round((correctCount / totalQuestions) * 100);
    const learningLevel = classifyLearningLevel(percentage);

    const topicBreakdown = Array.from(topicStats.values())
      .map((t) => {
        const accuracy =
          t.total > 0 ? Math.round((t.correct / t.total) * 100) : 0;
        const status =
          accuracy >= 75
            ? 'Strong'
            : accuracy >= 50
            ? 'Needs Improvement'
            : 'Weak';
        return {
          ...t,
          accuracy,
          status,
        };
      })
      .sort((a, b) => a.accuracy - b.accuracy);

    const strongTopics = topicBreakdown
      .filter((t) => t.accuracy >= 75)
      .map((t) => t.topic);
    const needsImprovementTopics = topicBreakdown
      .filter((t) => t.accuracy >= 50 && t.accuracy < 75)
      .map((t) => t.topic);
    const weakTopics = topicBreakdown
      .filter((t) => t.accuracy < 50)
      .map((t) => t.topic);

    const allTopicsNeedingHelp = [...weakTopics, ...needsImprovementTopics];

    const previousAttempt: any = await this.quizModel
      .findOne({
        userId: new Types.ObjectId(userId),
        ...(Types.ObjectId.isValid(body.chapterId)
          ? { chapterId: new Types.ObjectId(body.chapterId) }
          : {
              className: body.className,
              subject: body.subject,
              chapter: body.chapter,
            }),
      })
      .sort({ createdAt: -1 })
      .lean();

    const previousScore =
      previousAttempt && typeof previousAttempt.percentage === 'number'
        ? previousAttempt.percentage
        : null;
    const improvementDelta =
      previousScore !== null ? percentage - previousScore : null;

    const recommendedLectures =
      allTopicsNeedingHelp.length > 0 || percentage < 80
        ? await this.findMatchingLectures({
            className: body.className,
            subject: body.subject,
            chapterId: body.chapterId,
            chapterNumber: body.chapterNumber,
            chapterTitle: body.chapter,
            weakTopics:
              allTopicsNeedingHelp.length > 0
                ? allTopicsNeedingHelp
                : [body.chapter],
          })
        : [];

    let aiFeedback = '';
    try {
      const deltaLine =
        previousScore !== null && improvementDelta !== null
          ? `- Previous Score: ${previousScore}%, Change: ${improvementDelta >= 0 ? '+' : ''}${improvementDelta}%`
          : '- First attempt on this chapter.';

      const feedbackPrompt = `Student completed a ${body.difficulty} quiz on ${body.className} ${body.subject} — ${body.chapter}.
EXACT BACKEND-CALCULATED RESULTS (do NOT change these numbers):
- Score: ${correctCount}/${totalQuestions} (${percentage}%)
- Incorrect: ${incorrectCount}, Unanswered: ${unansweredCount}
- Topic Breakdown: ${topicBreakdown.map((t) => `${t.topic}: ${t.accuracy}% (${t.status})`).join(', ')}
${deltaLine}

Write 2-3 clear, encouraging, specific sentences of educational feedback naming exact strong topics and weak topics that need revision from the textbook.`;

      aiFeedback = await this.gemini.generate({
        prompt: feedbackPrompt,
        systemInstruction:
          'You are a supportive Pakistani Board AI Tutor. Interpret exact calculated quiz results concisely in plain English (2-3 sentences max).',
        expectJson: false,
        role: 'primary',
      });
    } catch {
      aiFeedback =
        strongTopics.length > 0 && allTopicsNeedingHelp.length > 0
          ? `You performed strongly in ${strongTopics.join(', ')}, while ${allTopicsNeedingHelp.join(', ')} need more textbook revision and practice.`
          : percentage >= 75
          ? `Great job scoring ${percentage}% on ${body.chapter}! Review any missed questions to reach 100% mastery.`
          : `You scored ${percentage}% on ${body.chapter}. Re-read the original textbook pages and watch the recommended lectures before retaking the quiz.`;
    }

    const savedAttempt = await this.quizModel.create({
      userId: new Types.ObjectId(userId),
      bookId: Types.ObjectId.isValid(body.bookId)
        ? new Types.ObjectId(body.bookId)
        : null,
      chapterId: Types.ObjectId.isValid(body.chapterId)
        ? new Types.ObjectId(body.chapterId)
        : null,
      className: body.className,
      board: 'Textbook',
      subject: body.subject,
      chapter: body.chapter,
      chapterNumber: body.chapterNumber || null,
      topic: topicBreakdown
        .map((t) => t.topic)
        .slice(0, 4)
        .join(', '),
      customPrompt: body.customPrompt || '',
      difficulty: body.difficulty || 'Medium',
      questionType: 'MCQs',
      questions: evaluatedQuestions,
      totalQuestions,
      correctCount,
      unansweredCount,
      score: correctCount,
      totalMarks: totalQuestions,
      percentage,
      timeTakenSeconds: Number(body.timeTakenSeconds || 0),
      learningLevel,
      chapterBreakdown: [
        {
          chapter: body.chapter,
          total: totalQuestions,
          correct: correctCount,
          accuracy: percentage,
        },
      ],
      topicBreakdown,
      strongTopics,
      weakTopics: allTopicsNeedingHelp,
      aiFeedback: String(aiFeedback || '').trim(),
      recommendedLectures,
      previousScore,
      improvementDelta,
      isAdaptive: false,
      sourceType: 'TEXTBOOK_RAG_QUIZ',
    });

    for (const tb of topicBreakdown) {
      const existingWeak = await this.weaknessModel.findOne({
        userId: new Types.ObjectId(userId),
        className: body.className,
        subject: body.subject,
        topic: tb.topic,
      });

      const status =
        tb.accuracy >= 75 ? 'Strong' : tb.accuracy >= 50 ? 'Moderate' : 'Weak';

      if (existingWeak) {
        const newAttempted = (existingWeak.questionsAttempted || 0) + tb.total;
        const newCorrect = (existingWeak.correctCount || 0) + tb.correct;
        const newWrong =
          (existingWeak.wrongCount || 0) + (tb.total - tb.correct);
        existingWeak.questionsAttempted = newAttempted;
        existingWeak.correctCount = newCorrect;
        existingWeak.wrongCount = newWrong;
        existingWeak.accuracy = tb.accuracy;
        existingWeak.status = status;
        existingWeak.priorityScore = Math.max(0, 100 - tb.accuracy);
        existingWeak.chapter = body.chapter;
        existingWeak.lastTestedAt = new Date();
        existingWeak.recommendation =
          tb.accuracy < 75
            ? `Revise "${tb.topic}" from ${body.chapter} textbook pages and practice a targeted quiz.`
            : `Strong grasp on "${tb.topic}". Try Hard difficulty questions to master numericals.`;
        await existingWeak.save();
      } else {
        await this.weaknessModel.create({
          userId: new Types.ObjectId(userId),
          className: body.className,
          subject: body.subject,
          chapter: body.chapter,
          topic: tb.topic,
          accuracy: tb.accuracy,
          questionsAttempted: tb.total,
          correctCount: tb.correct,
          wrongCount: tb.total - tb.correct,
          status,
          priorityScore: Math.max(0, 100 - tb.accuracy),
          pattern:
            tb.accuracy < 50
              ? 'Needs Textbook Revision'
              : tb.accuracy < 75
              ? 'Needs Practice'
              : 'Mastered',
          recommendation:
            tb.accuracy < 75
              ? `Revise "${tb.topic}" from ${body.chapter} textbook pages and watch recommended lectures.`
              : `Well understood! Maintain accuracy with harder problems.`,
          lastTestedAt: new Date(),
        });
      }
    }

    return {
      ok: true,
      attemptId: savedAttempt._id.toString(),
      result: {
        totalQuestions,
        correctCount,
        incorrectCount,
        unansweredCount,
        obtainedMarks: correctCount,
        totalMarks: totalQuestions,
        percentage,
        learningLevel,
        topicBreakdown,
        strongTopics,
        needsImprovementTopics,
        weakTopics,
        aiFeedback: String(aiFeedback || '').trim(),
        recommendedLectures,
        previousScore,
        improvementDelta,
        evaluatedQuestions,
      },
    };
  }

  async getStudentHistory(userId: string): Promise<any> {
    const attempts = await this.quizModel
      .find({ userId: new Types.ObjectId(userId) })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    return {
      attempts: attempts.map((a: any) => ({
        id: a._id.toString(),
        bookId: a.bookId ? a.bookId.toString() : null,
        chapterId: a.chapterId ? a.chapterId.toString() : null,
        className: a.className,
        subject: a.subject,
        chapter: a.chapter,
        topic: a.topic,
        customPrompt: a.customPrompt || '',
        difficulty: a.difficulty,
        totalQuestions: a.totalQuestions,
        correctCount: a.correctCount,
        unansweredCount: a.unansweredCount || 0,
        percentage: a.percentage,
        previousScore: a.previousScore ?? null,
        improvementDelta: a.improvementDelta ?? null,
        strongTopics: a.strongTopics || [],
        weakTopics: a.weakTopics || [],
        topicBreakdown: a.topicBreakdown || [],
        aiFeedback: a.aiFeedback || '',
        recommendedLectures: a.recommendedLectures || [],
        questions: a.questions || [],
        createdAt: a.createdAt,
      })),
    };
  }
}