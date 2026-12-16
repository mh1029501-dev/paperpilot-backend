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
import { TextbookSyncService } from '../study-assistant/textbook-sync.service';

@Injectable()
export class TextbookQuizService {
  constructor(
    private readonly gemini: GeminiService,
    private readonly textbookSync: TextbookSyncService,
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
  ) { }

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

  // ============================================================================
  // UNIFIED TEXTBOOK SYNC DELEGATION (SINGLE SOURCE OF TRUTH FOR ALL MODULES)
  // ============================================================================
  async processBookStructure(bookId: string): Promise<any> {
    return this.textbookSync.syncBookFromUploadedPdf(bookId);
  }

  async processChapterTopicsAndEmbeddings(
    bookId: string,
    chapterId: string,
  ): Promise<any> {
    return this.textbookSync.syncChapterDeepIndex(bookId, chapterId);
  }

  async updateChapterPageRange(
    chapterId: string,
    body: {
      number?: number;
      title?: string;
      startPdfPage: number;
      endPdfPage: number;
      printedStartPage?: number;
      printedEndPage?: number;
    },
  ): Promise<any> {
    return this.textbookSync.updateChapterMapping(chapterId, body);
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

  // Dynamic Class 9–12 catalog showing ONLY actual uploaded textbooks
  async getStudentCatalog(userId: string): Promise<any> {
    return this.textbookSync.getUnifiedCatalog(userId);
  }

  // Returns ONLY the synced real chapters for this specific uploaded book
  async getBookChaptersForStudent(bookId: string): Promise<any> {
    return this.textbookSync.getUnifiedBookChapters(bookId);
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
        .sort({ orderIndex: 1, order: 1 })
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

    // Enforce strict book-chapter isolation
    if (ch.bookId && ch.bookId.toString() !== b._id.toString()) {
      throw new BadRequestException(
        'Selected chapter does not belong to this uploaded textbook.',
      );
    }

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
      topics: topics.map((t: any, idx: number) => ({
        id: t._id.toString(),
        order: t.orderIndex ?? t.order ?? idx + 1,
        topicName: t.topicName,
        subtopics: t.subtopics || [],
        startPdfPage: t.startPdfPage || ch.startPdfPage || 1,
        endPdfPage: t.endPdfPage || ch.endPdfPage || 1,
        definitionsCount: (t.definitions || []).length,
        formulasCount: (t.formulas || []).length,
        examplesCount: (t.examples || []).length,
        numericalsCount: (t.numericalConcepts || t.numericals || []).length,
        exercisesCount: (t.exerciseQuestions || t.exercises || []).length,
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
          .sort({ orderIndex: 1, order: 1 })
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

    // Enforce strict book-chapter isolation
    if (ch.bookId && ch.bookId.toString() !== b._id.toString()) {
      throw new BadRequestException(
        'Selected chapter does not belong to this uploaded textbook.',
      );
    }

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
        const topicBody = String(t.summary || t.content || t.rawExcerpt || '');
        const combinedTopicText = this.normalizeText(
          `${t.topicName} ${(t.subtopics || []).join(' ')} ${topicBody.slice(0, 500)}`,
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
        (sum, t: any) =>
          sum + String(t.summary || t.content || t.rawExcerpt || '').trim().length,
        0,
      );

    // CRITICAL FOR SCANNED PDFs (like PCTB Physics 9 / Computer Science 10):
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
        const topicText = String(t.summary || t.content || t.rawExcerpt || '').trim();
        const numericalsList = t.numericalConcepts || t.numericals || [];
        const exercisesList = t.exerciseQuestions || t.exercises || [];
        const formulasList = Array.isArray(t.formulas)
          ? t.formulas.map((f: any) =>
            typeof f === 'string'
              ? `- ${f}`
              : `- ${f.name || 'Formula'}: ${f.formula || ''} (p.${f.pdfPage || t.startPdfPage})`,
          )
          : [];
        const defsList = Array.isArray(t.definitions)
          ? t.definitions.map((d: any) =>
            typeof d === 'string'
              ? `- ${d}`
              : `- ${d.term || ''}: ${d.definition || ''} (p.${d.pdfPage || t.startPdfPage})`,
          )
          : [];

        const lines = [
          `### TOPIC: ${t.topicName} (PDF Pages ${t.startPdfPage}–${t.endPdfPage})`,
          t.subtopics?.length ? `Subtopics: ${t.subtopics.join(', ')}` : '',
          topicText ? `Textbook Content: ${topicText}` : '',
          t.keyConcepts?.length
            ? `Key Concepts:\n- ${t.keyConcepts.join('\n- ')}`
            : '',
          defsList.length ? `Definitions:\n${defsList.join('\n')}` : '',
          formulasList.length ? `Formulas:\n${formulasList.join('\n')}` : '',
          t.examples?.length
            ? `Solved Examples:\n- ${t.examples.join('\n- ')}`
            : '',
          numericalsList.length
            ? `Numericals:\n- ${numericalsList.join('\n- ')}`
            : '',
          exercisesList.length
            ? `Exercises:\n- ${exercisesList.join('\n- ')}`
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
${chapterPdfSlice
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
    bookId?: string;
    chapterId?: string;
    chapterNumber?: number;
    chapterTitle?: string;
    weakTopics: string[];
  }): Promise<any[]> {
    // Use unified textbook-aware lecture matcher (matches Book + Chapter + Topic with no duplicates)
    try {
      const synced = await this.textbookSync.findMatchedLectures({
        className: params.className,
        subjectName: params.subject,
        bookId: params.bookId,
        chapterId: params.chapterId,
        chapterNumber: params.chapterNumber,
        chapterTitle: params.chapterTitle,
        topic: params.weakTopics?.[0] || '',
      });
      if (Array.isArray(synced) && synced.length > 0) {
        return synced.slice(0, 6);
      }
    } catch {
      // fallback to direct match below if needed
    }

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
      if (
        params.bookId &&
        pl.bookId &&
        String(pl.bookId) !== String(params.bookId)
      ) {
        continue;
      }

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
        `${pl.lectureTitle || ''} ${pl.playlistTitle || ''} ${pl.chapterName || ''} ${pl.topic || ''}`,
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
            pl.topic ||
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
          bookId: body.bookId,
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