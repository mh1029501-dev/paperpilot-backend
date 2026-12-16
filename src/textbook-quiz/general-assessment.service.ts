import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { PDFDocument } from 'pdf-lib';
import { GeminiService } from '../ai/gemini.service';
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
  Subject,
  SubjectDocument,
  WeaknessReport,
  WeaknessReportDocument,
} from '../schemas/schemas';
import { SubjectPlaylist } from '../playlists/playlist.schema';
import {
  ChapterGeneralAssessment,
  ChapterGeneralAssessmentDocument,
  TextbookPage,
  TextbookPageDocument,
  TextbookTopic,
  TextbookTopicDocument,
} from './textbook-quiz.schema';

export type AssessmentCoverageType =
  | 'SELECTED_TOPICS'
  | 'HALF_CHAPTER'
  | 'FULL_CHAPTER';

interface NormalizedQuestion {
  questionId: string;
  question: string;
  options: string[];
  correctAnswerIndex: number;
  topic: string;
  chapter: string;
  sourcePdfPage: number;
  cognitiveLevel: string;
  difficulty: string;
  explanation: string;
}

@Injectable()
export class GeneralAssessmentService {
  private readonly logger = new Logger(GeneralAssessmentService.name);

  private readonly pdfBufferCache = new Map<
    string,
    { buffer: Buffer; expiresAt: number }
  >();

  constructor(
    @InjectModel(Book.name) private bookModel: Model<BookDocument>,
    @InjectModel(Chapter.name) private chapterModel: Model<ChapterDocument>,
    @InjectModel(ClassLevel.name)
    private classLevelModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(TextbookPage.name)
    private pageModel: Model<TextbookPageDocument>,
    @InjectModel(TextbookTopic.name)
    private topicModel: Model<TextbookTopicDocument>,
    @InjectModel(ChapterGeneralAssessment.name)
    private assessmentModel: Model<ChapterGeneralAssessmentDocument>,
    @InjectModel(QuizAttempt.name)
    private quizAttemptModel: Model<QuizAttemptDocument>,
    @InjectModel(WeaknessReport.name)
    private weaknessModel: Model<WeaknessReportDocument>,
    @InjectModel(RecordedLecture.name)
    private lectureModel: Model<RecordedLectureDocument>,
    @InjectModel(SubjectPlaylist.name)
    private playlistModel: Model<any>,
    private gemini: GeminiService,
  ) {}

  private toObjectId(id: string, label: string): Types.ObjectId {
    if (!id || !Types.ObjectId.isValid(id)) {
      throw new BadRequestException(`Invalid ${label} ID.`);
    }
    return new Types.ObjectId(id);
  }

  private cleanTopicLabel(raw: string): string {
    return String(raw || '')
      .replace(/^\s*(?:chapter\s*)?\d+(?:\.\d+)*\s*[:.\-–—)]*\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private normalizeTextForMatch(raw: string): string {
    return this.cleanTopicLabel(raw)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private resolveChapterPageBounds(chapter: any, book: any): {
    startPdfPage: number;
    endPdfPage: number;
  } {
    let start = Number(chapter?.startPdfPage) || 0;
    let end = Number(chapter?.endPdfPage) || 0;

    if ((!start || !end) && typeof chapter?.pageRange === 'string') {
      const match = chapter.pageRange.match(/(\d+)\s*[-–—to]+\s*(\d+)/i);
      if (match) {
        start = Number(match[1]) || start;
        end = Number(match[2]) || end;
      }
    }

    const totalBookPages = Number(book?.totalPages) || 0;
    start = Math.max(1, start || 1);
    end = Math.max(
      start,
      end ||
        (totalBookPages > 0 ? Math.min(start + 25, totalBookPages) : start + 20),
    );
    if (totalBookPages > 0 && end > totalBookPages) {
      end = totalBookPages;
    }

    return { startPdfPage: start, endPdfPage: end };
  }

  private buildContentSignature(chapter: any, book: any): string {
    const { startPdfPage, endPdfPage } = this.resolveChapterPageBounds(
      chapter,
      book,
    );
    const totalPages = Number(book?.totalPages) || 0;
    return `v1:${startPdfPage}-${endPdfPage}:${totalPages}`;
  }

  private async getBookAndChapterContext(bookId: string, chapterId: string) {
    const bId = this.toObjectId(bookId, 'book');
    const cId = this.toObjectId(chapterId, 'chapter');

    const [book, chapter] = await Promise.all([
      this.bookModel.findById(bId).lean(),
      this.chapterModel.findById(cId).lean(),
    ]);

    if (!book) throw new NotFoundException('Uploaded textbook not found.');
    if (!chapter) throw new NotFoundException('Selected chapter not found.');

    const [classDoc, subjectDoc, topics, pages] = await Promise.all([
      book.classId ? this.classLevelModel.findById(book.classId).lean() : null,
      book.subjectId ? this.subjectModel.findById(book.subjectId).lean() : null,
      this.topicModel
        .find({ bookId: bId, chapterId: cId })
        .sort({ orderIndex: 1 })
        .lean(),
      this.pageModel
        .find({ bookId: bId, chapterId: cId })
        .sort({ pdfPageNumber: 1 })
        .lean(),
    ]);

    const className = (classDoc as any)?.name || 'Class 9';
    const subjectName = (subjectDoc as any)?.name || 'Physics';
    const { startPdfPage, endPdfPage } = this.resolveChapterPageBounds(
      chapter,
      book,
    );
    const contentSignature = this.buildContentSignature(chapter, book);

    return {
      book,
      chapter,
      className,
      subjectName,
      topics,
      pages,
      startPdfPage,
      endPdfPage,
      contentSignature,
    };
  }

  private async getPdfBuffer(
    bookId: string,
    pdfUrl: string,
  ): Promise<Buffer | null> {
    if (!pdfUrl) return null;
    const cached = this.pdfBufferCache.get(bookId);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.buffer;
    }

    try {
      const res = await fetch(pdfUrl);
      if (!res.ok) return null;
      const arrBuf = await res.arrayBuffer();
      const buffer = Buffer.from(arrBuf);

      if (this.pdfBufferCache.size > 4) {
        const oldest = this.pdfBufferCache.keys().next().value;
        if (oldest) this.pdfBufferCache.delete(oldest);
      }
      this.pdfBufferCache.set(bookId, {
        buffer,
        expiresAt: Date.now() + 2 * 60 * 1000,
      });
      return buffer;
    } catch (err: any) {
      this.logger.warn(`Failed to download textbook PDF: ${err?.message || err}`);
      return null;
    }
  }

  private async sliceChapterPdfBase64(
    bookId: string,
    pdfUrl: string,
    startPage: number,
    endPage: number,
    maxPages = 16,
  ): Promise<{ mimeType: string; base64Data: string } | null> {
    try {
      const pdfBuffer = await this.getPdfBuffer(bookId, pdfUrl);
      if (!pdfBuffer) return null;

      const srcDoc = await PDFDocument.load(pdfBuffer, {
        ignoreEncryption: true,
      });
      const totalPages = srcDoc.getPageCount();
      if (totalPages === 0) return null;

      const safeStart = Math.max(1, Math.min(startPage, totalPages));
      const safeEnd = Math.max(
        safeStart,
        Math.min(endPage, totalPages, safeStart + maxPages - 1),
      );

      const pageIndices: number[] = [];
      for (let p = safeStart; p <= safeEnd; p++) {
        pageIndices.push(p - 1);
      }

      const outDoc = await PDFDocument.create();
      const copiedPages = await outDoc.copyPages(srcDoc, pageIndices);
      copiedPages.forEach((page) => outDoc.addPage(page));

      const outBytes = await outDoc.save();
      if (outBytes.byteLength > 17 * 1024 * 1024) {
        const halfIndices = pageIndices.slice(
          0,
          Math.max(1, Math.floor(pageIndices.length / 2)),
        );
        const smallerDoc = await PDFDocument.create();
        const smallerPages = await smallerDoc.copyPages(srcDoc, halfIndices);
        smallerPages.forEach((p) => smallerDoc.addPage(p));
        const smallerBytes = await smallerDoc.save();
        return {
          mimeType: 'application/pdf',
          base64Data: Buffer.from(smallerBytes).toString('base64'),
        };
      }

      return {
        mimeType: 'application/pdf',
        base64Data: Buffer.from(outBytes).toString('base64'),
      };
    } catch (err: any) {
      this.logger.warn(`PDF slice skipped: ${err?.message || err}`);
      return null;
    }
  }

  private buildTextContextForRange(
    pages: any[],
    topics: any[],
    chapter: any,
    rangeStart: number,
    rangeEnd: number,
  ): { textContext: string; meaningfulCharCount: number } {
    const filteredPages = pages.filter(
      (p) => p.pdfPageNumber >= rangeStart && p.pdfPageNumber <= rangeEnd,
    );

    const pageBlocks = filteredPages
      .map((p) => {
        const clean = String(p.text || '').replace(/\s+/g, ' ').trim();
        if (clean.length < 30) return '';
        return `[PDF Page ${p.pdfPageNumber}]: ${clean}`;
      })
      .filter(Boolean);

    const joinedPages = pageBlocks.join('\n\n');

    const topicBlocks = topics.map((t) => {
      const defs = Array.isArray(t.definitions)
        ? t.definitions
            .map((d: any) =>
              typeof d === 'string'
                ? d
                : `${d?.term || ''}: ${d?.definition || ''}`,
            )
            .filter(Boolean)
            .join('; ')
        : '';
      const formulas = Array.isArray(t.formulas) ? t.formulas.join('; ') : '';
      const concepts = Array.isArray(t.keyConcepts)
        ? t.keyConcepts.join('; ')
        : '';
      const exercises = Array.isArray(t.exerciseQuestions)
        ? t.exerciseQuestions.slice(0, 6).join('; ')
        : '';
      return [
        `Topic: ${this.cleanTopicLabel(t.topicName)} (PDF p.${t.startPdfPage}-${t.endPdfPage})`,
        t.summary ? `Summary: ${t.summary}` : '',
        defs ? `Definitions: ${defs}` : '',
        formulas ? `Formulas: ${formulas}` : '',
        concepts ? `Key Concepts: ${concepts}` : '',
        exercises ? `Exercises: ${exercises}` : '',
        t.rawExcerpt ? `Excerpt: ${String(t.rawExcerpt).slice(0, 900)}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    });

    const rawChapterText = String(chapter?.rawText || '').trim();
    const combined = [
      topicBlocks.length
        ? `--- EXTRACTED CHAPTER TOPICS ---\n${topicBlocks.join('\n\n')}`
        : '',
      joinedPages
        ? `--- TEXTBOOK PAGES (PDF ${rangeStart}-${rangeEnd}) ---\n${joinedPages.slice(0, 18000)}`
        : rawChapterText.length > 400
          ? `--- CHAPTER TEXT ---\n${rawChapterText.slice(0, 16000)}`
          : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const meaningfulCharCount = joinedPages.length + rawChapterText.length;
    return { textContext: combined, meaningfulCharCount };
  }

  private normalizeGeneratedQuestions(
    rawQuestions: any[],
    chapterTitle: string,
    defaultStartPage: number,
    defaultEndPage: number,
    idPrefix: string,
  ): NormalizedQuestion[] {
    if (!Array.isArray(rawQuestions)) return [];

    const seen = new Set<string>();
    const normalized: NormalizedQuestion[] = [];

    for (let i = 0; i < rawQuestions.length; i++) {
      const q = rawQuestions[i];
      const questionText = String(q?.question || '').trim();
      if (!questionText || questionText.length < 8) continue;

      const dedupeKey = questionText
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 80);
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const rawOptions = Array.isArray(q?.options) ? q.options : [];
      const options = rawOptions
        .map((opt: any) =>
          String(opt || '')
            .replace(/^[A-Da-d][).:\-]\s*/, '')
            .trim(),
        )
        .filter(Boolean)
        .slice(0, 4);

      if (options.length < 4) continue;

      let correctIndex = Number(q?.correctAnswerIndex);
      if (
        !Number.isInteger(correctIndex) ||
        correctIndex < 0 ||
        correctIndex > 3
      ) {
        const answerStr = String(q?.correctAnswer || '').trim().toLowerCase();
        const foundIdx = options.findIndex(
          (o: string) => o.toLowerCase() === answerStr,
        );
        if (foundIdx >= 0) {
          correctIndex = foundIdx;
        } else if (/^[a-d]$/i.test(answerStr)) {
          correctIndex = answerStr.charCodeAt(0) - 97;
        } else {
          correctIndex = 0;
        }
      }

      const rawPage = Number(q?.sourcePdfPage);
      const sourcePdfPage =
        Number.isFinite(rawPage) &&
        rawPage >= defaultStartPage &&
        rawPage <= defaultEndPage
          ? Math.round(rawPage)
          : defaultStartPage;

      const cleanTopic =
        this.cleanTopicLabel(q?.topic || '') ||
        this.cleanTopicLabel(chapterTitle) ||
        'Chapter Concept';

      normalized.push({
        questionId: `${idPrefix}_${Date.now()}_${normalized.length + 1}`,
        question: questionText,
        options,
        correctAnswerIndex: Math.min(3, Math.max(0, correctIndex)),
        topic: cleanTopic,
        chapter: chapterTitle,
        sourcePdfPage,
        cognitiveLevel: String(q?.cognitiveLevel || 'Conceptual').trim(),
        difficulty: String(q?.difficulty || 'Balanced').trim(),
        explanation:
          String(q?.explanation || '').trim() ||
          `Grounded in ${chapterTitle} (PDF page ${sourcePdfPage}).`,
      });
    }

    return normalized;
  }

  private sanitizeQuestionsForClient(questions: any[]) {
    return (questions || []).map((q) => ({
      questionId: q.questionId,
      question: q.question,
      options: q.options,
      topic: q.topic,
      chapter: q.chapter,
      sourcePdfPage: q.sourcePdfPage,
      cognitiveLevel: q.cognitiveLevel || 'Conceptual',
      difficulty: q.difficulty || 'Balanced',
    }));
  }

  private formatAssessmentResponse(doc: any) {
    if (!doc) return null;
    return {
      assessmentId: String(doc._id),
      bookId: String(doc.bookId),
      chapterId: String(doc.chapterId),
      className: doc.className || '',
      subjectName: doc.subjectName || '',
      chapterNumber: doc.chapterNumber || 1,
      chapterTitle: doc.chapterTitle || '',
      assessmentVersion: doc.assessmentVersion || 1,
      status: doc.status,
      coverageType: doc.coverageType,
      selectedTopics: doc.selectedTopics || [],
      savedCustomPrompt: doc.savedCustomPrompt || '',
      savedSelectedTopics: doc.savedSelectedTopics || [],
      totalQuestions: doc.totalQuestions || 0,
      correctAnswers: doc.correctAnswers || 0,
      incorrectAnswers: doc.incorrectAnswers || 0,
      unansweredCount: doc.unansweredCount || 0,
      overallScore: doc.overallScore || 0,
      timeTakenSeconds: doc.timeTakenSeconds || 0,
      topicWiseScores: doc.topicWiseScores || [],
      strongTopics: doc.strongTopics || [],
      needsImprovementTopics: doc.needsImprovementTopics || [],
      weakTopics: doc.weakTopics || [],
      aiLearningPlan: doc.aiLearningPlan || null,
      recommendedLectures: doc.recommendedLectures || [],
      completedAt: doc.completedAt || null,
      personalizedAttemptsCount: doc.personalizedAttemptsCount || 0,
      improvementHistory: doc.improvementHistory || [],
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  // =========================================================================
  // 0. UPLOADED TEXTBOOK CATALOG & CHAPTERS WITH TOPICS
  // =========================================================================
  async getUploadedTextbookCatalog() {
    const [books, classLevels, subjects] = await Promise.all([
      this.bookModel
        .find({ isPublished: { $ne: false } })
        .sort({ createdAt: -1 })
        .lean(),
      this.classLevelModel.find().lean(),
      this.subjectModel.find().lean(),
    ]);

    const classMap = new Map<string, string>();
    for (const c of classLevels as any[]) {
      classMap.set(String(c._id), String(c.name || 'Class 9'));
    }

    const subjectMap = new Map<string, string>();
    for (const s of subjects as any[]) {
      subjectMap.set(String(s._id), String(s.name || 'Subject'));
    }

    const grouped = new Map<string, any[]>();
    for (const b of books as any[]) {
      const className = classMap.get(String(b.classId)) || 'Class 9';
      const subjectName = subjectMap.get(String(b.subjectId)) || 'Subject';

      const formattedBook = {
        _id: String(b._id),
        title: b.title || `${className} ${subjectName} Textbook`,
        className,
        subjectName,
        totalPages: Number(b.totalPages) || 0,
        totalChapters: Number(b.totalChapters) || 0,
        processingStatus: b.processingStatus || 'UPLOADED',
        processingProgress: Number(b.processingProgress) || 0,
      };

      if (!grouped.has(className)) {
        grouped.set(className, []);
      }
      grouped.get(className)!.push(formattedBook);
    }

    const classes = Array.from(grouped.entries())
      .map(([className, classBooks]) => ({
        className,
        bookCount: classBooks.length,
        books: classBooks,
      }))
      .sort((a, b) => {
        const na = Number(a.className.match(/\d+/)?.[0] || 99);
        const nb = Number(b.className.match(/\d+/)?.[0] || 99);
        return na - nb;
      });

    return { classes };
  }

  async getChaptersWithTopics(bookId: string) {
    const bId = this.toObjectId(bookId, 'book');
    const [book, chapters, topics] = await Promise.all([
      this.bookModel.findById(bId).lean(),
      this.chapterModel.find({ bookId: bId }).sort({ number: 1 }).lean(),
      this.topicModel.find({ bookId: bId }).sort({ orderIndex: 1 }).lean(),
    ]);

    if (!book) {
      throw new NotFoundException('Uploaded textbook not found.');
    }

    const topicsByChapter = new Map<string, any[]>();
    for (const t of topics as any[]) {
      const key = String(t.chapterId);
      if (!topicsByChapter.has(key)) topicsByChapter.set(key, []);
      topicsByChapter.get(key)!.push({
        _id: String(t._id),
        topicName: this.cleanTopicLabel(t.topicName),
        startPdfPage: Number(t.startPdfPage) || 1,
        endPdfPage: Number(t.endPdfPage) || 1,
        summary: t.summary || '',
        definitionsCount: Array.isArray(t.definitions) ? t.definitions.length : 0,
        formulasCount: Array.isArray(t.formulas) ? t.formulas.length : 0,
      });
    }

    const formattedChapters = (chapters as any[]).map((ch) => {
      const { startPdfPage, endPdfPage } = this.resolveChapterPageBounds(
        ch,
        book,
      );
      const extractedTopics = topicsByChapter.get(String(ch._id)) || [];
      return {
        _id: String(ch._id),
        number: Number(ch.number) || 1,
        title: ch.title || `Chapter ${ch.number || 1}`,
        startPdfPage,
        endPdfPage,
        printedStartPage: ch.printedStartPage || null,
        printedEndPage: ch.printedEndPage || null,
        totalChapterPages: Math.max(1, endPdfPage - startPdfPage + 1),
        extractedTopics,
        topics: extractedTopics.length > 0 ? extractedTopics : ch.topics || [],
      };
    });

    return {
      book: {
        _id: String(book._id),
        title: book.title,
        totalPages: Number(book.totalPages) || 0,
      },
      chapters: formattedChapters,
    };
  }

  // =========================================================================
  // 1. CHECK ASSESSMENT STATUS + SAVED CUSTOM PROMPT
  // =========================================================================
  async getAssessmentStatus(
    studentId: string,
    bookId: string,
    chapterId: string,
  ) {
    const sId = this.toObjectId(studentId, 'student');
    const bId = this.toObjectId(bookId, 'book');
    const cId = this.toObjectId(chapterId, 'chapter');

    const { contentSignature } = await this.getBookAndChapterContext(
      bookId,
      chapterId,
    );

    const allRecords = await this.assessmentModel
      .find({ studentId: sId, bookId: bId, chapterId: cId })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();

    const latestCompleted =
      allRecords.find((r) => r.status === 'COMPLETED') || null;
    const latestAny = allRecords[0] || null;

    const savedCustomPrompt =
      latestAny?.savedCustomPrompt ||
      latestCompleted?.savedCustomPrompt ||
      '';
    const savedSelectedTopics =
      (latestAny?.savedSelectedTopics?.length
        ? latestAny.savedSelectedTopics
        : latestCompleted?.savedSelectedTopics) || [];

    const versionChanged = Boolean(
      latestCompleted &&
        latestCompleted.contentSignature &&
        latestCompleted.contentSignature !== contentSignature,
    );

    return {
      completed: Boolean(latestCompleted),
      versionChanged,
      assessment: latestCompleted
        ? this.formatAssessmentResponse(latestCompleted)
        : null,
      savedCustomPrompt,
      savedSelectedTopics,
      history: allRecords
        .filter((r) => r.status === 'COMPLETED')
        .map((r) => ({
          assessmentId: String(r._id),
          coverageType: r.coverageType,
          overallScore: r.overallScore,
          totalQuestions: r.totalQuestions,
          correctAnswers: r.correctAnswers,
          weakTopicsCount: (r.weakTopics || []).length,
          strongTopicsCount: (r.strongTopics || []).length,
          completedAt: r.completedAt || (r as any).updatedAt || null,
        })),
    };
  }

  // =========================================================================
  // 2. SAVE CUSTOM PROMPT (SURVIVES REDIRECT & PAGE REFRESH)
  // =========================================================================
  async saveCustomPrompt(
    studentId: string,
    dto: {
      bookId: string;
      chapterId: string;
      customPrompt?: string;
      selectedTopics?: string[];
    },
  ) {
    const sId = this.toObjectId(studentId, 'student');
    const ctx = await this.getBookAndChapterContext(dto.bookId, dto.chapterId);
    const cleanPrompt = String(dto.customPrompt || '').trim();
    const cleanTopics = Array.isArray(dto.selectedTopics)
      ? dto.selectedTopics.map((t) => String(t || '').trim()).filter(Boolean)
      : [];

    const latest = await this.assessmentModel
      .findOne({
        studentId: sId,
        bookId: ctx.book._id,
        chapterId: ctx.chapter._id,
      })
      .sort({ createdAt: -1 });

    if (latest) {
      latest.savedCustomPrompt = cleanPrompt;
      latest.savedSelectedTopics = cleanTopics;
      await latest.save();
    } else {
      await this.assessmentModel.create({
        studentId: sId,
        bookId: ctx.book._id,
        subjectId: ctx.book.subjectId || null,
        subjectName: ctx.subjectName,
        className: ctx.className,
        chapterId: ctx.chapter._id,
        chapterNumber: ctx.chapter.number || 1,
        chapterTitle: ctx.chapter.title || '',
        assessmentVersion: 1,
        contentSignature: ctx.contentSignature,
        status: 'PENDING_ASSESSMENT',
        coverageType: 'FULL_CHAPTER',
        savedCustomPrompt: cleanPrompt,
        savedSelectedTopics: cleanTopics,
      });
    }

    const completedDoc = await this.assessmentModel
      .findOne({
        studentId: sId,
        bookId: ctx.book._id,
        chapterId: ctx.chapter._id,
        status: 'COMPLETED',
      })
      .sort({ createdAt: -1 })
      .lean();

    return {
      saved: true,
      completed: Boolean(completedDoc),
      savedCustomPrompt: cleanPrompt,
      savedSelectedTopics: cleanTopics,
    };
  }

  // =========================================================================
  // 3. GENERATE GENERAL AI ASSESSMENT (10 / 15 / 30 MCQs)
  // =========================================================================
  async generateGeneralAssessment(
    studentId: string,
    dto: {
      bookId: string;
      chapterId: string;
      coverageType: AssessmentCoverageType;
      selectedTopics?: string[];
      savedCustomPrompt?: string;
      savedSelectedTopics?: string[];
    },
  ) {
    const sId = this.toObjectId(studentId, 'student');
    const ctx = await this.getBookAndChapterContext(dto.bookId, dto.chapterId);

    const coverageType: AssessmentCoverageType =
      dto.coverageType === 'SELECTED_TOPICS' ||
      dto.coverageType === 'HALF_CHAPTER' ||
      dto.coverageType === 'FULL_CHAPTER'
        ? dto.coverageType
        : 'FULL_CHAPTER';

    const allTopicNames = ctx.topics
      .map((t) => this.cleanTopicLabel(t.topicName))
      .filter(Boolean);

    let targetQuestionCount = 30;
    let coveredTopics: string[] = [];
    let pageStart = ctx.startPdfPage;
    let pageEnd = ctx.endPdfPage;

    if (coverageType === 'SELECTED_TOPICS') {
      targetQuestionCount = 10;
      const requested = Array.isArray(dto.selectedTopics)
        ? dto.selectedTopics
            .map((t) => this.cleanTopicLabel(t))
            .filter(Boolean)
            .slice(0, 10)
        : [];
      if (requested.length === 0) {
        coveredTopics =
          allTopicNames.length > 0
            ? allTopicNames.slice(0, 10)
            : [this.cleanTopicLabel(ctx.chapter.title)];
      } else {
        coveredTopics = requested;
      }
    } else if (coverageType === 'HALF_CHAPTER') {
      targetQuestionCount = 15;
      const halfTopicCount = Math.max(1, Math.ceil(allTopicNames.length / 2));
      coveredTopics =
        allTopicNames.length > 0
          ? allTopicNames.slice(0, halfTopicCount)
          : [this.cleanTopicLabel(ctx.chapter.title)];
      pageEnd = Math.max(
        pageStart,
        Math.ceil((ctx.startPdfPage + ctx.endPdfPage) / 2),
      );
    } else {
      targetQuestionCount = 30;
      coveredTopics =
        allTopicNames.length > 0
          ? allTopicNames
          : [this.cleanTopicLabel(ctx.chapter.title)];
    }

    const generateBatch = async (params: {
      count: number;
      batchStartPage: number;
      batchEndPage: number;
      batchTopics: string[];
      batchLabel: string;
    }): Promise<NormalizedQuestion[]> => {
      const { textContext, meaningfulCharCount } = this.buildTextContextForRange(
        ctx.pages,
        ctx.topics,
        ctx.chapter,
        params.batchStartPage,
        params.batchEndPage,
      );

      const needsMultimodalPdf = meaningfulCharCount < 1200;
      const pdfInline = needsMultimodalPdf
        ? await this.sliceChapterPdfBase64(
            String(ctx.book._id),
            ctx.book.pdfUrl,
            params.batchStartPage,
            params.batchEndPage,
            16,
          )
        : null;

      if (!pdfInline && meaningfulCharCount < 200 && textContext.length < 200) {
        throw new BadRequestException(
          'Textbook content could not be read for this chapter. Please ask Admin to verify the uploaded PDF and chapter page range.',
        );
      }

      const systemInstruction = `You are PaperPilot AI's Textbook General Assessment Engine for Pakistani Board Students (${ctx.className} ${ctx.subjectName}).
CRITICAL GROUNDING RULES:
1. Read the actual uploaded textbook content (provided as extracted text and/or original scanned textbook PDF pages ${params.batchStartPage}–${params.batchEndPage}).
2. Generate EXACTLY ${params.count} unique, accurate 4-option MCQs strictly from the provided textbook content (definitions, concepts, formulas, solved examples, numericals, tables, diagrams, and chapter exercises).
3. Do NOT invent out-of-book content or fabricated facts.
4. Evaluate a BALANCED mix of Basic (~35%), Conceptual (~40%), and Application/Numerical (~25%) understanding.
5. EVERY question MUST be mapped to its exact, clean textbook topic name (WITHOUT section numbers like "1.1" — e.g. "Physical and Non-Physical Quantities", "Base and Derived Physical Quantities", "Measuring Instruments", "Scientific Notation"). If only one broad chapter topic was listed, read the actual section headings inside the textbook pages and map each MCQ to its specific textbook topic heading!
6. Distribute questions evenly across all distinct topics in this coverage range.
7. Return STRICT valid JSON only.`;

      const prompt = `Book: "${ctx.book.title}"
Class: ${ctx.className}
Subject: ${ctx.subjectName}
Chapter ${ctx.chapter.number}: ${ctx.chapter.title}
Assessment Coverage: ${coverageType} (${params.batchLabel})
PDF Page Range for this batch: PDF pages ${params.batchStartPage} to ${params.batchEndPage}
Target Question Count: EXACTLY ${params.count} MCQs
Topics to Cover: ${params.batchTopics.join(', ')}

${textContext ? textContext : 'Read the attached original textbook PDF pages visually (including headings, definitions, formulas, tables, diagrams, examples, and exercises).'}

Return strictly this JSON structure:
{
  "questions": [
    {
      "question": "Clear, textbook-grounded MCQ statement",
      "options": ["Option A text", "Option B text", "Option C text", "Option D text"],
      "correctAnswerIndex": 0,
      "topic": "Exact clean textbook topic name without section numbering",
      "sourcePdfPage": ${params.batchStartPage},
      "cognitiveLevel": "Basic | Conceptual | Application",
      "explanation": "1-2 sentence explanation citing the textbook concept/definition/formula"
    }
  ]
}`;

      const aiRes = await this.gemini.generate({
        prompt,
        systemInstruction,
        inlineData: pdfInline,
        expectJson: true,
        modelRole: 'primary',
      });

      const rawList = Array.isArray(aiRes)
        ? aiRes
        : Array.isArray(aiRes?.questions)
          ? aiRes.questions
          : [];

      return this.normalizeGeneratedQuestions(
        rawList,
        ctx.chapter.title,
        params.batchStartPage,
        params.batchEndPage,
        `ga_${params.batchLabel.replace(/\W+/g, '').toLowerCase()}`,
      );
    };

    let allQuestions: NormalizedQuestion[] = [];

    if (coverageType === 'FULL_CHAPTER' && pageEnd - pageStart >= 5) {
      const midPage = Math.floor((pageStart + pageEnd) / 2);
      const halfIdx = Math.max(1, Math.ceil(coveredTopics.length / 2));
      const firstHalfTopics = coveredTopics.slice(0, halfIdx);
      const secondHalfTopics =
        coveredTopics.length > 1
          ? coveredTopics.slice(halfIdx)
          : coveredTopics;

      const [firstBatch, secondBatch] = await Promise.all([
        generateBatch({
          count: 15,
          batchStartPage: pageStart,
          batchEndPage: midPage,
          batchTopics: firstHalfTopics,
          batchLabel: 'Full Chapter Part 1 (First Half)',
        }),
        generateBatch({
          count: 15,
          batchStartPage: Math.min(midPage + 1, pageEnd),
          batchEndPage: pageEnd,
          batchTopics: secondHalfTopics,
          batchLabel: 'Full Chapter Part 2 (Second Half)',
        }),
      ]);

      allQuestions = [...firstBatch, ...secondBatch];
    } else {
      allQuestions = await generateBatch({
        count: targetQuestionCount,
        batchStartPage: pageStart,
        batchEndPage: pageEnd,
        batchTopics: coveredTopics,
        batchLabel:
          coverageType === 'HALF_CHAPTER'
            ? 'Half Chapter Assessment'
            : coverageType === 'SELECTED_TOPICS'
              ? 'Selected Topics Assessment'
              : 'Full Chapter Assessment',
      });
    }

    const seenTexts = new Set<string>();
    const finalQuestions: NormalizedQuestion[] = [];
    for (const q of allQuestions) {
      const k = q.question.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80);
      if (seenTexts.has(k)) continue;
      seenTexts.add(k);
      finalQuestions.push({
        ...q,
        questionId: `ga_q_${finalQuestions.length + 1}`,
      });
      if (finalQuestions.length >= targetQuestionCount) break;
    }

    if (finalQuestions.length === 0) {
      throw new BadRequestException(
        'Could not generate General Assessment questions from this chapter. Please try again.',
      );
    }

    const previousRecord = await this.assessmentModel
      .findOne({
        studentId: sId,
        bookId: ctx.book._id,
        chapterId: ctx.chapter._id,
      })
      .sort({ createdAt: -1 })
      .lean();

    const savedCustomPrompt =
      dto.savedCustomPrompt !== undefined
        ? String(dto.savedCustomPrompt).trim()
        : previousRecord?.savedCustomPrompt || '';

    const savedSelectedTopics =
      Array.isArray(dto.savedSelectedTopics) && dto.savedSelectedTopics.length
        ? dto.savedSelectedTopics
        : previousRecord?.savedSelectedTopics || [];

    const existingCompletedCount = await this.assessmentModel.countDocuments({
      studentId: sId,
      bookId: ctx.book._id,
      chapterId: ctx.chapter._id,
      status: 'COMPLETED',
    });

    const distinctCoveredTopics = Array.from(
      new Set(finalQuestions.map((q) => q.topic).filter(Boolean)),
    );

    const assessmentDoc = await this.assessmentModel.create({
      studentId: sId,
      bookId: ctx.book._id,
      subjectId: ctx.book.subjectId || null,
      subjectName: ctx.subjectName,
      className: ctx.className,
      chapterId: ctx.chapter._id,
      chapterNumber: ctx.chapter.number || 1,
      chapterTitle: ctx.chapter.title || '',
      assessmentVersion: existingCompletedCount + 1,
      contentSignature: ctx.contentSignature,
      status: 'IN_PROGRESS',
      coverageType,
      selectedTopics: distinctCoveredTopics,
      savedCustomPrompt,
      savedSelectedTopics,
      questions: finalQuestions,
      totalQuestions: finalQuestions.length,
      improvementHistory: previousRecord?.improvementHistory || [],
      personalizedAttemptsCount: previousRecord?.personalizedAttemptsCount || 0,
    });

    return {
      assessmentId: String(assessmentDoc._id),
      coverageType,
      totalQuestions: finalQuestions.length,
      coveredTopics: distinctCoveredTopics,
      chapterNumber: ctx.chapter.number,
      chapterTitle: ctx.chapter.title,
      questions: this.sanitizeQuestionsForClient(finalQuestions),
    };
  }

  // =========================================================================
  // REAL RECORDED LECTURES MATCHER (ONLY WEAK / NEEDS-IMPROVEMENT TOPICS)
  // =========================================================================
  private async findWeakTopicRecordedLectures(params: {
    className: string;
    subjectName: string;
    bookId: Types.ObjectId;
    chapterId: Types.ObjectId;
    chapterNumber: number;
    chapterTitle: string;
    targetWeakTopics: string[];
  }): Promise<any[]> {
    const {
      className,
      subjectName,
      bookId,
      chapterId,
      chapterNumber,
      chapterTitle,
      targetWeakTopics,
    } = params;

    if (!targetWeakTopics || targetWeakTopics.length === 0) {
      return [];
    }

    const normalizedTargets = targetWeakTopics.map((t) => ({
      original: t,
      norm: this.normalizeTextForMatch(t),
      words: this.normalizeTextForMatch(t)
        .split(' ')
        .filter((w) => w.length > 2),
    }));

    const classNumMatch = className.match(/\d+/);
    const classRegex = classNumMatch
      ? new RegExp(classNumMatch[0], 'i')
      : new RegExp(className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const subjectRegex = new RegExp(
      subjectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      'i',
    );

    const [playlists, recordedLectures] = await Promise.all([
      this.playlistModel
        .find({
          isActive: { $ne: false },
          isSystemMarker: { $ne: true },
          $or: [
            { bookId },
            { className: classRegex, subjectName: subjectRegex },
          ],
        })
        .lean(),
      this.lectureModel
        .find({
          isPublished: { $ne: false },
          chapterId,
        })
        .lean(),
    ]);

    const candidates: Array<{
      id: string;
      title: string;
      youtubeUrl: string;
      playlistUrl: string;
      playlistId: string;
      matchedTopic: string;
      score: number;
      source: string;
      duration: string;
      instructor: string;
    }> = [];

    const scoreAgainstWeakTopics = (
      haystackRaw: string,
      isSameChapter: boolean,
    ) => {
      const hay = this.normalizeTextForMatch(haystackRaw);
      let bestTopic = '';
      let bestScore = 0;

      for (const target of normalizedTargets) {
        if (!target.norm) continue;
        let s = 0;
        if (hay.includes(target.norm)) {
          s += 10;
        } else {
          for (const w of target.words) {
            if (hay.includes(w)) s += 3;
          }
        }
        if (s > bestScore) {
          bestScore = s;
          bestTopic = target.original;
        }
      }

      if (bestScore === 0 && isSameChapter) {
        bestScore = 2;
        bestTopic = targetWeakTopics[0];
      }

      return { bestScore, bestTopic };
    };

    for (const lec of recordedLectures) {
      const url = lec.youtubeUrl || lec.playlistUrl || lec.videoUrl || '';
      if (!url) continue;
      const haystack = `${lec.title || ''} ${lec.topic || ''} ${lec.description || ''} ${chapterTitle}`;
      const { bestScore, bestTopic } = scoreAgainstWeakTopics(haystack, true);
      if (bestScore > 0) {
        candidates.push({
          id: String(lec._id),
          title: lec.title || `${chapterTitle} Lecture`,
          youtubeUrl: lec.youtubeUrl || '',
          playlistUrl: lec.playlistUrl || lec.youtubeUrl || lec.videoUrl || '',
          playlistId: '',
          matchedTopic: bestTopic,
          score: bestScore + 2,
          source: 'RecordedLecture',
          duration: lec.duration || '',
          instructor: lec.instructor || 'PaperPilot Faculty',
        });
      }
    }

    for (const pl of playlists) {
      const url = pl.youtubeUrl || pl.playlistUrl || '';
      if (!url) continue;
      const isSameChapter =
        String(pl.chapterId || '') === String(chapterId) ||
        Number(pl.chapterNumber) === Number(chapterNumber) ||
        (pl.chapterName &&
          this.normalizeTextForMatch(pl.chapterName).includes(
            this.normalizeTextForMatch(chapterTitle).slice(0, 15),
          ));

      const haystack = `${pl.lectureTitle || ''} ${pl.playlistTitle || ''} ${pl.chapterName || ''} ${pl.bookName || ''}`;
      const { bestScore, bestTopic } = scoreAgainstWeakTopics(
        haystack,
        Boolean(isSameChapter),
      );

      if (bestScore > 0) {
        candidates.push({
          id: String(pl._id),
          title:
            pl.lectureTitle || pl.playlistTitle || `${subjectName} Lecture`,
          youtubeUrl: pl.youtubeUrl || '',
          playlistUrl: pl.playlistUrl || pl.youtubeUrl || '',
          playlistId: pl.playlistId || '',
          matchedTopic: bestTopic,
          score: bestScore + (isSameChapter ? 3 : 0),
          source: 'SubjectPlaylist',
          duration: '',
          instructor: `${className} ${subjectName}`,
        });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const seenUrls = new Set<string>();
    const unique: any[] = [];
    for (const item of candidates) {
      const key = (item.youtubeUrl || item.playlistUrl || item.playlistId)
        .trim()
        .toLowerCase();
      if (!key || seenUrls.has(key)) continue;
      seenUrls.add(key);
      unique.push({
        id: item.id,
        title: item.title,
        youtubeUrl: item.youtubeUrl,
        playlistUrl: item.playlistUrl,
        playlistId: item.playlistId,
        matchedTopic: item.matchedTopic,
        source: item.source,
        duration: item.duration,
        instructor: item.instructor,
      });
      if (unique.length >= 6) break;
    }

    return unique;
  }

  // =========================================================================
  // 4. SUBMIT GENERAL ASSESSMENT → BACKEND ANALYSIS + AI LEARNING PLAN
  // =========================================================================
  async submitGeneralAssessment(
    studentId: string,
    dto: {
      assessmentId: string;
      answers: Record<string, any>;
      timeTakenSeconds?: number;
    },
  ) {
    const sId = this.toObjectId(studentId, 'student');
    const aId = this.toObjectId(dto.assessmentId, 'assessment');

    const assessment = await this.assessmentModel.findOne({
      _id: aId,
      studentId: sId,
    });

    if (!assessment) {
      throw new NotFoundException('General Assessment record not found.');
    }

    const questions = Array.isArray(assessment.questions)
      ? assessment.questions
      : [];
    if (questions.length === 0) {
      throw new BadRequestException('Assessment has no questions to evaluate.');
    }

    const submittedAnswers: Record<string, any> = dto.answers || {};
    let correctAnswers = 0;
    let incorrectAnswers = 0;
    let unansweredCount = 0;

    const topicAccumulator = new Map<
      string,
      {
        topic: string;
        correct: number;
        total: number;
        pages: Set<number>;
      }
    >();

    const incorrectQuestionSummary: any[] = [];
    const questionReview: any[] = [];

    for (const q of questions) {
      const qId = String(q.questionId);
      const rawAns: any = submittedAnswers[qId];
      const hasAnswer =
        rawAns !== null &&
        rawAns !== undefined &&
        String(rawAns).trim() !== '' &&
        !Number.isNaN(Number(rawAns));
      const selectedIndex = hasAnswer ? Number(rawAns) : null;
      const correctIndex = Number(q.correctAnswerIndex) || 0;
      const isCorrect = hasAnswer && selectedIndex === correctIndex;

      if (!hasAnswer) {
        unansweredCount++;
        incorrectAnswers++;
      } else if (isCorrect) {
        correctAnswers++;
      } else {
        incorrectAnswers++;
      }

      const topicName =
        this.cleanTopicLabel(q.topic || '') ||
        this.cleanTopicLabel(assessment.chapterTitle) ||
        'Chapter Concept';

      if (!topicAccumulator.has(topicName)) {
        topicAccumulator.set(topicName, {
          topic: topicName,
          correct: 0,
          total: 0,
          pages: new Set<number>(),
        });
      }
      const bucket = topicAccumulator.get(topicName)!;
      bucket.total += 1;
      if (isCorrect) bucket.correct += 1;
      if (Number(q.sourcePdfPage) > 0) bucket.pages.add(Number(q.sourcePdfPage));

      if (!isCorrect) {
        incorrectQuestionSummary.push({
          topic: topicName,
          question: q.question,
          sourcePdfPage: Number(q.sourcePdfPage) || 1,
          correctAnswer: Array.isArray(q.options) ? q.options[correctIndex] : '',
          studentAnswer:
            selectedIndex !== null && Array.isArray(q.options)
              ? q.options[selectedIndex] || 'Unanswered'
              : 'Unanswered',
        });
      }

      questionReview.push({
        questionId: qId,
        question: q.question,
        options: q.options || [],
        correctAnswerIndex: correctIndex,
        selectedAnswerIndex: selectedIndex,
        isCorrect,
        topic: topicName,
        sourcePdfPage: Number(q.sourcePdfPage) || 1,
        cognitiveLevel: q.cognitiveLevel || 'Conceptual',
        explanation: q.explanation || '',
      });
    }

    const totalQuestions = questions.length;
    const overallScore = Math.round((correctAnswers / totalQuestions) * 100);

    const topicWiseScores = Array.from(topicAccumulator.values())
      .map((entry) => {
        const percentage = Math.round((entry.correct / entry.total) * 100);
        const status =
          percentage >= 75
            ? 'Strong'
            : percentage >= 50
              ? 'Needs Improvement'
              : 'Weak';
        return {
          topic: entry.topic,
          correct: entry.correct,
          total: entry.total,
          percentage,
          status,
          sourcePages: Array.from(entry.pages).sort((a, b) => a - b),
        };
      })
      .sort((a, b) => a.percentage - b.percentage);

    const weakTopics = topicWiseScores
      .filter((t) => t.status === 'Weak')
      .map((t) => t.topic);
    const needsImprovementTopics = topicWiseScores
      .filter((t) => t.status === 'Needs Improvement')
      .map((t) => t.topic);
    const strongTopics = topicWiseScores
      .filter((t) => t.status === 'Strong')
      .map((t) => t.topic);

    const topicsNeedingHelp = [...weakTopics, ...needsImprovementTopics];

    const recommendedLectures = await this.findWeakTopicRecordedLectures({
      className: assessment.className,
      subjectName: assessment.subjectName,
      bookId: assessment.bookId,
      chapterId: assessment.chapterId,
      chapterNumber: assessment.chapterNumber,
      chapterTitle: assessment.chapterTitle,
      targetWeakTopics: topicsNeedingHelp,
    });

    const aiLearningPlan = await this.generateAiLearningPlan({
      className: assessment.className,
      subjectName: assessment.subjectName,
      chapterNumber: assessment.chapterNumber,
      chapterTitle: assessment.chapterTitle,
      overallScore,
      totalQuestions,
      correctAnswers,
      topicWiseScores,
      weakTopics,
      needsImprovementTopics,
      strongTopics,
      incorrectQuestionSummary: incorrectQuestionSummary.slice(0, 12),
      savedCustomPrompt: assessment.savedCustomPrompt || '',
      recommendedLecturesCount: recommendedLectures.length,
    });

    const completedAt = new Date();
    const existingHistory = Array.isArray(assessment.improvementHistory)
      ? assessment.improvementHistory
      : [];
    const updatedHistory = [
      ...existingHistory,
      {
        attemptId: String(assessment._id),
        date: completedAt,
        score: overallScore,
        type: 'GENERAL_ASSESSMENT',
        coverageType: assessment.coverageType,
        topicsTested: topicWiseScores.map((t) => t.topic),
        deltaFromBaseline: 0,
      },
    ];

    assessment.status = 'COMPLETED';
    assessment.studentAnswers = submittedAnswers;
    assessment.totalQuestions = totalQuestions;
    assessment.correctAnswers = correctAnswers;
    assessment.incorrectAnswers = incorrectAnswers;
    assessment.unansweredCount = unansweredCount;
    assessment.overallScore = overallScore;
    assessment.timeTakenSeconds = Number(dto.timeTakenSeconds) || 0;
    assessment.topicWiseScores = topicWiseScores;
    assessment.strongTopics = strongTopics;
    assessment.needsImprovementTopics = needsImprovementTopics;
    assessment.weakTopics = weakTopics;
    assessment.incorrectQuestionSummary = incorrectQuestionSummary;
    assessment.aiLearningPlan = aiLearningPlan;
    assessment.recommendedLectures = recommendedLectures;
    assessment.completedAt = completedAt;
    assessment.improvementHistory = updatedHistory;
    await assessment.save();

    await this.syncAssessmentToDashboardAndWeakness({
      studentId: sId,
      assessment,
      topicWiseScores,
      strongTopics,
      weakTopics,
      questionReview,
      recommendedLectures,
      aiLearningPlan,
    });

    return {
      unlocked: true,
      assessment: this.formatAssessmentResponse(assessment.toObject()),
      questionReview,
    };
  }

  private async generateAiLearningPlan(params: {
    className: string;
    subjectName: string;
    chapterNumber: number;
    chapterTitle: string;
    overallScore: number;
    totalQuestions: number;
    correctAnswers: number;
    topicWiseScores: any[];
    weakTopics: string[];
    needsImprovementTopics: string[];
    strongTopics: string[];
    incorrectQuestionSummary: any[];
    savedCustomPrompt: string;
    recommendedLecturesCount: number;
  }) {
    const fallbackPages = params.topicWiseScores
      .filter((t) => t.status !== 'Strong')
      .flatMap((t) =>
        (t.sourcePages || []).map((p: number) => ({
          page: p,
          topic: t.topic,
          reason: `Review ${t.topic} (${t.percentage}% — ${t.status}) directly from your textbook.`,
        })),
      )
      .slice(0, 8);

    const fallbackPlan = {
      overallSummary:
        params.weakTopics.length > 0
          ? `You scored ${params.overallScore}% (${params.correctAnswers}/${params.totalQuestions}) on Chapter ${params.chapterNumber}. Focus first on ${params.weakTopics.slice(0, 3).join(', ')} by reviewing the recommended textbook pages${params.recommendedLecturesCount > 0 ? ' and watching the matched recorded lectures' : ''} before practicing personalized quizzes.`
          : `Great job! You scored ${params.overallScore}% (${params.correctAnswers}/${params.totalQuestions}) across Chapter ${params.chapterNumber}. You are ready for targeted personalized practice on advanced concepts and numericals.`,
      prioritizedWeakTopics: params.topicWiseScores
        .filter((t) => t.status !== 'Strong')
        .map((t, idx) => ({
          topic: t.topic,
          percentage: t.percentage,
          status: t.status,
          priority: idx + 1,
          recommendedPages: t.sourcePages || [],
          reason: `Scored ${t.correct}/${t.total} (${t.percentage}%) in this topic.`,
          studyTip: `Read the definitions, formulas, and solved examples of ${t.topic} on PDF page(s) ${(t.sourcePages || []).join(', ') || 'in this chapter'} carefully.`,
        })),
      strongTopicsSummary:
        params.strongTopics.length > 0
          ? `You demonstrated strong mastery in: ${params.strongTopics.join(', ')}. PaperPilot AI will avoid repeating basic questions from these topics and focus on higher-order application when practiced.`
          : 'Complete the recommended topic reviews below to build strong mastery across this chapter.',
      recommendedTextbookPages: fallbackPages,
      preparationSuggestions: [
        params.weakTopics.length > 0
          ? `Start by revising ${params.weakTopics[0]} directly from the Original Textbook Chapter Reader.`
          : `Review any missed conceptual questions from Chapter ${params.chapterNumber}.`,
        'Write down key definitions, SI units, and formulas from your weak topics before starting your Personalized Practice Quiz.',
        params.savedCustomPrompt
          ? `Once reviewed, return to your saved custom quiz prompt ("${params.savedCustomPrompt}") to test your improvement.`
          : 'Return to the Personalized Practice Quiz section to strengthen weak areas with AI-calibrated difficulty.',
      ],
      practiceFirstTopics: [
        ...params.weakTopics,
        ...params.needsImprovementTopics,
      ].slice(0, 5),
    };

    try {
      const systemInstruction = `You are PaperPilot AI's Personal Academic Coach for ${params.className} ${params.subjectName}.
Interpret the student's ACTUAL backend-calculated General Assessment results below and produce a clear, encouraging, actionable personalized learning plan.
RULES:
- NEVER alter or invent scores — use the exact topic percentages and textbook page numbers provided.
- Prioritize weak topics (< 50%) first, then Needs Improvement (50–74%).
- Acknowledge strong topics (>= 75%).
- Keep advice crisp, student-friendly, and directly tied to the textbook.
- Return STRICT valid JSON only.`;

      const prompt = `Chapter ${params.chapterNumber}: ${params.chapterTitle}
Overall Score: ${params.overallScore}% (${params.correctAnswers}/${params.totalQuestions})
Topic-Wise Scores: ${JSON.stringify(params.topicWiseScores)}
Weak Topics: ${JSON.stringify(params.weakTopics)}
Needs Improvement Topics: ${JSON.stringify(params.needsImprovementTopics)}
Strong Topics: ${JSON.stringify(params.strongTopics)}
Sample Missed Questions: ${JSON.stringify(params.incorrectQuestionSummary)}
Student's Saved Goal Prompt: "${params.savedCustomPrompt || 'None'}"
Matched Recorded Lectures Available: ${params.recommendedLecturesCount}

Return JSON with this exact schema:
{
  "overallSummary": "2-3 sentence tailored diagnosis and action summary",
  "prioritizedWeakTopics": [
    {
      "topic": "Topic name",
      "percentage": 30,
      "status": "Weak | Needs Improvement",
      "priority": 1,
      "recommendedPages": [7, 8],
      "reason": "Brief explanation of what needs work based on missed questions",
      "studyTip": "Specific 1-sentence study tip for this topic"
    }
  ],
  "strongTopicsSummary": "1-2 sentence recognition of strong topics",
  "recommendedTextbookPages": [
    { "page": 7, "topic": "Topic name", "reason": "What to review on this page" }
  ],
  "preparationSuggestions": ["3 to 5 clear, actionable preparation steps"],
  "practiceFirstTopics": ["Ordered list of topics to practice first"]
}`;

      const aiPlan = await this.gemini.generate({
        prompt,
        systemInstruction,
        expectJson: true,
        modelRole: 'primary',
      });

      return {
        overallSummary:
          typeof aiPlan?.overallSummary === 'string' &&
          aiPlan.overallSummary.trim()
            ? aiPlan.overallSummary.trim()
            : fallbackPlan.overallSummary,
        prioritizedWeakTopics:
          Array.isArray(aiPlan?.prioritizedWeakTopics) &&
          aiPlan.prioritizedWeakTopics.length > 0
            ? aiPlan.prioritizedWeakTopics
            : fallbackPlan.prioritizedWeakTopics,
        strongTopicsSummary:
          typeof aiPlan?.strongTopicsSummary === 'string' &&
          aiPlan.strongTopicsSummary.trim()
            ? aiPlan.strongTopicsSummary.trim()
            : fallbackPlan.strongTopicsSummary,
        recommendedTextbookPages:
          Array.isArray(aiPlan?.recommendedTextbookPages) &&
          aiPlan.recommendedTextbookPages.length > 0
            ? aiPlan.recommendedTextbookPages
            : fallbackPlan.recommendedTextbookPages,
        preparationSuggestions:
          Array.isArray(aiPlan?.preparationSuggestions) &&
          aiPlan.preparationSuggestions.length > 0
            ? aiPlan.preparationSuggestions.map(String)
            : fallbackPlan.preparationSuggestions,
        practiceFirstTopics:
          Array.isArray(aiPlan?.practiceFirstTopics) &&
          aiPlan.practiceFirstTopics.length > 0
            ? aiPlan.practiceFirstTopics.map(String)
            : fallbackPlan.practiceFirstTopics,
      };
    } catch (err: any) {
      this.logger.warn(
        `AI learning plan used structured fallback: ${err?.message || err}`,
      );
      return fallbackPlan;
    }
  }

  private async syncAssessmentToDashboardAndWeakness(params: {
    studentId: Types.ObjectId;
    assessment: ChapterGeneralAssessmentDocument;
    topicWiseScores: any[];
    strongTopics: string[];
    weakTopics: string[];
    questionReview: any[];
    recommendedLectures: any[];
    aiLearningPlan: any;
  }) {
    const {
      studentId,
      assessment,
      topicWiseScores,
      strongTopics,
      weakTopics,
      questionReview,
      recommendedLectures,
      aiLearningPlan,
    } = params;

    const learningLevel =
      assessment.overallScore >= 75
        ? 'Advanced'
        : assessment.overallScore >= 50
          ? 'Intermediate'
          : 'Beginner';

    try {
      await this.quizAttemptModel.create({
        userId: studentId,
        bookId: assessment.bookId,
        chapterId: assessment.chapterId,
        className: assessment.className || 'Class 9',
        subject: assessment.subjectName || 'Physics',
        chapter: `Chapter ${assessment.chapterNumber}: ${assessment.chapterTitle}`,
        topic: `General Assessment (${assessment.coverageType.replace(/_/g, ' ')})`,
        difficulty: 'Balanced',
        questionType: 'MCQs',
        questions: questionReview,
        totalQuestions: assessment.totalQuestions,
        correctCount: assessment.correctAnswers,
        unansweredCount: assessment.unansweredCount,
        score: assessment.correctAnswers,
        totalMarks: assessment.totalQuestions,
        percentage: assessment.overallScore,
        timeTakenSeconds: assessment.timeTakenSeconds || 0,
        learningLevel,
        topicBreakdown: topicWiseScores,
        strongTopics,
        weakTopics,
        aiFeedback: aiLearningPlan?.overallSummary || '',
        recommendedLectures,
        sourceType: 'GENERAL_ASSESSMENT',
      } as any);
    } catch (err: any) {
      this.logger.warn(`QuizAttempt sync warning: ${err?.message || err}`);
    }

    for (const t of topicWiseScores) {
      const mappedStatus =
        t.status === 'Strong'
          ? 'Strong'
          : t.status === 'Needs Improvement'
            ? 'Moderate'
            : 'Weak';

      try {
        await this.weaknessModel.findOneAndUpdate(
          {
            userId: studentId,
            subject: assessment.subjectName || 'Physics',
            chapter: `Chapter ${assessment.chapterNumber}: ${assessment.chapterTitle}`,
            topic: t.topic,
          },
          {
            $set: {
              className: assessment.className || 'Class 9',
              accuracy: t.percentage,
              questionsAttempted: t.total,
              correctCount: t.correct,
              wrongCount: Math.max(0, t.total - t.correct),
              status: mappedStatus,
              priorityScore: Math.max(0, 100 - t.percentage),
              pattern:
                mappedStatus === 'Weak'
                  ? 'Needs Immediate Revision'
                  : mappedStatus === 'Moderate'
                    ? 'Needs Practice'
                    : 'Mastered',
            },
          },
          { upsert: true, new: true },
        );
      } catch (err: any) {
        this.logger.warn(`WeaknessReport sync warning: ${err?.message || err}`);
      }
    }
  }

  async getAssessmentById(studentId: string, assessmentId: string) {
    const sId = this.toObjectId(studentId, 'student');
    const aId = this.toObjectId(assessmentId, 'assessment');

    const doc = await this.assessmentModel
      .findOne({ _id: aId, studentId: sId })
      .lean();
    if (!doc) {
      throw new NotFoundException('General Assessment not found.');
    }
    return this.formatAssessmentResponse(doc);
  }

  // =========================================================================
  // 5. GATED PERSONALIZED PRACTICE QUIZ GENERATOR (NO MANUAL DIFFICULTY!)
  // =========================================================================
  async generatePersonalizedQuiz(
    studentId: string,
    dto: {
      bookId: string;
      chapterId: string;
      selectedTopics?: string[];
      customPrompt?: string;
      questionCount?: number;
    },
  ) {
    const sId = this.toObjectId(studentId, 'student');
    const ctx = await this.getBookAndChapterContext(dto.bookId, dto.chapterId);

    const customPrompt = String(dto.customPrompt || '').trim();
    const selectedTopics = Array.isArray(dto.selectedTopics)
      ? dto.selectedTopics.map((t) => this.cleanTopicLabel(t)).filter(Boolean)
      : [];

    const latestCompleted = await this.assessmentModel
      .findOne({
        studentId: sId,
        bookId: ctx.book._id,
        chapterId: ctx.chapter._id,
        status: 'COMPLETED',
      })
      .sort({ createdAt: -1 });

    if (!latestCompleted) {
      await this.saveCustomPrompt(studentId, {
        bookId: dto.bookId,
        chapterId: dto.chapterId,
        customPrompt,
        selectedTopics,
      });

      return {
        requiresGeneralAssessment: true,
        message:
          'Before starting your personalized quiz, please complete your General Assessment. This will help PaperPilot AI understand your knowledge, identify your strong and weak topics, and prepare a personalized learning plan for you.',
        savedCustomPrompt: customPrompt,
        savedSelectedTopics: selectedTopics,
      };
    }

    if (customPrompt) {
      latestCompleted.savedCustomPrompt = customPrompt;
      latestCompleted.savedSelectedTopics = selectedTopics;
      await latestCompleted.save();
    }

    const effectivePrompt =
      customPrompt || latestCompleted.savedCustomPrompt || '';

    const allowedCounts = [5, 10, 15, 20];
    const requestedCount = Number(dto.questionCount) || 10;
    const questionCount = allowedCounts.includes(requestedCount)
      ? requestedCount
      : 10;

    const weakTopics = latestCompleted.weakTopics || [];
    const needsImprovementTopics = latestCompleted.needsImprovementTopics || [];
    const strongTopics = latestCompleted.strongTopics || [];
    const topicWiseScores = latestCompleted.topicWiseScores || [];
    const pastErrors = (latestCompleted.incorrectQuestionSummary || []).slice(
      0,
      10,
    );
    const history = latestCompleted.improvementHistory || [];
    const attemptsSoFar = Number(latestCompleted.personalizedAttemptsCount) || 0;

    const autoDifficultyStrategy =
      weakTopics.length > 0 && attemptsSoFar === 0
        ? 'Foundational-to-Conceptual Progression (prioritizing weak topics first, starting from clear textbook foundations and stepping up)'
        : weakTopics.length > 0 && attemptsSoFar >= 1
          ? 'Progressive Reinforcement (building from weak-topic fundamentals toward conceptual & numerical mastery based on improvement history)'
          : needsImprovementTopics.length > 0
            ? 'Conceptual & Application Calibration (strengthening moderate topics to Strong mastery)'
            : 'Advanced Application & Challenging Numericals (student already mastered fundamentals)';

    const { textContext, meaningfulCharCount } = this.buildTextContextForRange(
      ctx.pages,
      ctx.topics,
      ctx.chapter,
      ctx.startPdfPage,
      ctx.endPdfPage,
    );

    const needsMultimodalPdf = meaningfulCharCount < 1200;
    const pdfInline = needsMultimodalPdf
      ? await this.sliceChapterPdfBase64(
          String(ctx.book._id),
          ctx.book.pdfUrl,
          ctx.startPdfPage,
          ctx.endPdfPage,
          20,
        )
      : null;

    if (!pdfInline && meaningfulCharCount < 200 && textContext.length < 200) {
      throw new BadRequestException(
        'Textbook content for this chapter is not readable yet. Please verify the uploaded PDF in Admin Panel.',
      );
    }

    const systemInstruction = `You are PaperPilot AI's Personalized Practice Quiz Engine for ${ctx.className} ${ctx.subjectName}.
You MUST generate a textbook-grounded personalized MCQ quiz tailored to this student's actual General Assessment performance and learning plan.

STRICT RULES:
1. Ground 100% of questions in the actual uploaded textbook chapter (Chapter ${ctx.chapter.number}: ${ctx.chapter.title}, PDF pages ${ctx.startPdfPage}–${ctx.endPdfPage}).
2. Respect the student's Custom Prompt (even if written naturally without section numbers or with minor spelling typos) and Selected Topics.
3. If the student's custom prompt asks for a topic genuinely OUTSIDE this chapter (e.g. a completely unrelated subject or different chapter), return:
   { "outOfChapter": true, "reason": "Brief explanation", "suggestedTopics": ["3-5 real topics from this chapter"] }
4. AUTOMATIC DIFFICULTY CALIBRATION (no manual difficulty chosen):
   - For WEAK topics (< 50%): Prioritize strongly! Start with clear foundational definitions/concepts and gradually step up difficulty.
   - For NEEDS IMPROVEMENT topics (50–74%): Target conceptual clarity and address their previous incorrect answers.
   - For STRONG topics (>= 75%): Avoid repetitive easy basics; generate deeper application/reasoning/numerical questions when those topics are requested.
5. Map every MCQ to its clean textbook topic name (without numbering like "1.1") and exact sourcePdfPage.
6. Return STRICT valid JSON only.`;

    const prompt = `Book: "${ctx.book.title}"
Class: ${ctx.className} | Subject: ${ctx.subjectName}
Chapter ${ctx.chapter.number}: ${ctx.chapter.title} (PDF pages ${ctx.startPdfPage}–${ctx.endPdfPage})
Requested Question Count: EXACTLY ${questionCount} MCQs

--- STUDENT'S GENERAL ASSESSMENT PERFORMANCE PROFILE ---
General Assessment Score: ${latestCompleted.overallScore}%
Prior Personalized Practice Attempts: ${attemptsSoFar}
AI Difficulty Calibration Mode: ${autoDifficultyStrategy}
Topic-Wise Scores: ${JSON.stringify(topicWiseScores)}
Weak Topics (< 50% — HIGH PRIORITY): ${JSON.stringify(weakTopics)}
Needs Improvement Topics (50–74%): ${JSON.stringify(needsImprovementTopics)}
Strong Topics (>= 75% — avoid easy repetition): ${JSON.stringify(strongTopics)}
Previous Incorrect Questions (re-test these concepts from fresh angles): ${JSON.stringify(pastErrors)}
Recent Improvement History: ${JSON.stringify(history.slice(-5))}
AI Learning Plan Summary: ${latestCompleted.aiLearningPlan?.overallSummary || ''}

--- STUDENT'S REQUEST ---
Selected Topics: ${selectedTopics.length ? selectedTopics.join(', ') : 'Use custom prompt & weak-topic priority'}
Custom Prompt: "${effectivePrompt || 'Generate a personalized practice quiz prioritizing my weak topics from this chapter.'}"

${textContext ? textContext : 'Read the attached original textbook PDF pages visually (headings, definitions, formulas, diagrams, examples, numericals, exercises).'}

Return strictly this JSON structure:
{
  "outOfChapter": false,
  "personalizationNote": "1-2 sentence explanation of how this quiz was personalized based on the student's General Assessment",
  "questions": [
    {
      "question": "Textbook-grounded MCQ statement",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctAnswerIndex": 0,
      "topic": "Clean textbook topic name without section numbering",
      "sourcePdfPage": ${ctx.startPdfPage},
      "difficulty": "Foundational | Conceptual | Challenging",
      "cognitiveLevel": "Basic | Conceptual | Application",
      "explanation": "Clear explanation grounded in the textbook"
    }
  ]
}`;

    const aiRes = await this.gemini.generate({
      prompt,
      systemInstruction,
      inlineData: pdfInline,
      expectJson: true,
      modelRole: 'primary',
    });

    if (aiRes?.outOfChapter) {
      return {
        outOfChapter: true,
        message:
          aiRes.reason ||
          `That topic does not appear in Chapter ${ctx.chapter.number}: ${ctx.chapter.title}.`,
        suggestedTopics: Array.isArray(aiRes.suggestedTopics)
          ? aiRes.suggestedTopics.map((t: any) => this.cleanTopicLabel(t))
          : ctx.topics.map((t) => this.cleanTopicLabel(t.topicName)).slice(0, 6),
      };
    }

    const rawQuestions = Array.isArray(aiRes)
      ? aiRes
      : Array.isArray(aiRes?.questions)
        ? aiRes.questions
        : [];

    const normalized = this.normalizeGeneratedQuestions(
      rawQuestions,
      ctx.chapter.title,
      ctx.startPdfPage,
      ctx.endPdfPage,
      'pq',
    ).slice(0, questionCount);

    if (normalized.length === 0) {
      throw new BadRequestException(
        'Could not generate personalized questions from the textbook right now. Please try again.',
      );
    }

    latestCompleted.studentAnswers = {
      ...(latestCompleted.studentAnswers || {}),
      __activePersonalizedQuiz: {
        quizSessionId: `pqs_${Date.now()}`,
        createdAt: new Date().toISOString(),
        customPrompt: effectivePrompt,
        personalizationNote:
          typeof aiRes?.personalizationNote === 'string' &&
          aiRes.personalizationNote.trim()
            ? aiRes.personalizationNote.trim()
            : autoDifficultyStrategy,
        autoDifficultyStrategy,
        questions: normalized,
      },
    };
    latestCompleted.markModified('studentAnswers');
    await latestCompleted.save();

    return {
      requiresGeneralAssessment: false,
      quizSessionId:
        latestCompleted.studentAnswers.__activePersonalizedQuiz.quizSessionId,
      assessmentId: String(latestCompleted._id),
      chapterNumber: ctx.chapter.number,
      chapterTitle: ctx.chapter.title,
      autoDifficultyStrategy,
      personalizationNote:
        latestCompleted.studentAnswers.__activePersonalizedQuiz
          .personalizationNote,
      totalQuestions: normalized.length,
      questions: this.sanitizeQuestionsForClient(normalized),
    };
  }

  // =========================================================================
  // 6. SUBMIT PERSONALIZED PRACTICE QUIZ → BACKEND GRADING & IMPROVEMENT TRACKING
  // =========================================================================
  async submitPersonalizedQuiz(
    studentId: string,
    dto: {
      assessmentId: string;
      quizSessionId?: string;
      answers: Record<string, any>;
      timeTakenSeconds?: number;
    },
  ) {
    const sId = this.toObjectId(studentId, 'student');
    const aId = this.toObjectId(dto.assessmentId, 'assessment');

    const assessment = await this.assessmentModel.findOne({
      _id: aId,
      studentId: sId,
    });
    if (!assessment) {
      throw new NotFoundException('Chapter assessment profile not found.');
    }

    const activeQuiz = assessment.studentAnswers?.__activePersonalizedQuiz;
    const questions: NormalizedQuestion[] = Array.isArray(activeQuiz?.questions)
      ? activeQuiz.questions
      : [];

    if (questions.length === 0) {
      throw new BadRequestException(
        'No active personalized quiz session found. Please generate a new personalized quiz.',
      );
    }

    const submittedAnswers: Record<string, any> = dto.answers || {};
    let correctCount = 0;
    let incorrectCount = 0;
    let unansweredCount = 0;

    const topicAcc = new Map<
      string,
      { topic: string; correct: number; total: number; pages: Set<number> }
    >();
    const questionReview: any[] = [];
    const newMissed: any[] = [];

    for (const q of questions) {
      const qId = String(q.questionId);
      const rawAns: any = submittedAnswers[qId];
      const hasAnswer =
        rawAns !== null &&
        rawAns !== undefined &&
        String(rawAns).trim() !== '' &&
        !Number.isNaN(Number(rawAns));
      const selectedIndex = hasAnswer ? Number(rawAns) : null;
      const correctIndex = Number(q.correctAnswerIndex) || 0;
      const isCorrect = hasAnswer && selectedIndex === correctIndex;

      if (!hasAnswer) {
        unansweredCount++;
        incorrectCount++;
      } else if (isCorrect) {
        correctCount++;
      } else {
        incorrectCount++;
      }

      const topicName =
        this.cleanTopicLabel(q.topic || '') ||
        this.cleanTopicLabel(assessment.chapterTitle);
      if (!topicAcc.has(topicName)) {
        topicAcc.set(topicName, {
          topic: topicName,
          correct: 0,
          total: 0,
          pages: new Set<number>(),
        });
      }
      const bucket = topicAcc.get(topicName)!;
      bucket.total += 1;
      if (isCorrect) bucket.correct += 1;
      if (Number(q.sourcePdfPage) > 0) bucket.pages.add(Number(q.sourcePdfPage));

      if (!isCorrect) {
        newMissed.push({
          topic: topicName,
          question: q.question,
          sourcePdfPage: Number(q.sourcePdfPage) || 1,
        });
      }

      questionReview.push({
        questionId: qId,
        question: q.question,
        options: q.options || [],
        correctAnswerIndex: correctIndex,
        selectedAnswerIndex: selectedIndex,
        isCorrect,
        topic: topicName,
        sourcePdfPage: Number(q.sourcePdfPage) || 1,
        difficulty: q.difficulty || 'Personalized',
        explanation: q.explanation || '',
      });
    }

    const totalQuestions = questions.length;
    const percentage = Math.round((correctCount / totalQuestions) * 100);
    const baselineScore = Number(assessment.overallScore) || 0;
    const deltaFromBaseline = percentage - baselineScore;

    const topicBreakdown = Array.from(topicAcc.values())
      .map((entry) => {
        const pct = Math.round((entry.correct / entry.total) * 100);
        return {
          topic: entry.topic,
          correct: entry.correct,
          total: entry.total,
          percentage: pct,
          status:
            pct >= 75 ? 'Strong' : pct >= 50 ? 'Needs Improvement' : 'Weak',
          sourcePages: Array.from(entry.pages).sort((a, b) => a - b),
        };
      })
      .sort((a, b) => a.percentage - b.percentage);

    const weakTopics = topicBreakdown
      .filter((t) => t.status === 'Weak')
      .map((t) => t.topic);
    const needsImprovementTopics = topicBreakdown
      .filter((t) => t.status === 'Needs Improvement')
      .map((t) => t.topic);
    const strongTopics = topicBreakdown
      .filter((t) => t.status === 'Strong')
      .map((t) => t.topic);

    const recommendedLectures = await this.findWeakTopicRecordedLectures({
      className: assessment.className,
      subjectName: assessment.subjectName,
      bookId: assessment.bookId,
      chapterId: assessment.chapterId,
      chapterNumber: assessment.chapterNumber,
      chapterTitle: assessment.chapterTitle,
      targetWeakTopics: [...weakTopics, ...needsImprovementTopics],
    });

    let aiFeedback =
      deltaFromBaseline >= 0
        ? `Great progress! You scored ${percentage}% (${deltaFromBaseline >= 0 ? `+${deltaFromBaseline}%` : `${deltaFromBaseline}%`} compared to your ${baselineScore}% General Assessment baseline).`
        : `You scored ${percentage}% in this personalized practice. Review the highlighted textbook pages for ${weakTopics.join(', ') || 'missed questions'} and practice again.`;

    try {
      const fb = await this.gemini.generate({
        prompt: `Student completed a Personalized Practice Quiz on ${assessment.className} ${assessment.subjectName} Chapter ${assessment.chapterNumber}: ${assessment.chapterTitle}.
General Assessment Baseline Score: ${baselineScore}%
New Practice Score: ${percentage}% (Delta: ${deltaFromBaseline >= 0 ? '+' : ''}${deltaFromBaseline}%)
Topic Breakdown: ${JSON.stringify(topicBreakdown)}
Write 2–3 encouraging, specific sentences of feedback advising what improved and what to practice next.`,
        systemInstruction:
          'You are PaperPilot AI Academic Tutor. Give crisp, factual, encouraging feedback.',
        expectJson: false,
        modelRole: 'primary',
      });
      if (typeof fb === 'string' && fb.trim()) {
        aiFeedback = fb.trim();
      }
    } catch {
      // keep clean deterministic feedback
    }

    const learningLevel =
      percentage >= 75
        ? 'Advanced'
        : percentage >= 50
          ? 'Intermediate'
          : 'Beginner';

    const savedAttempt = await this.quizAttemptModel.create({
      userId: sId,
      bookId: assessment.bookId,
      chapterId: assessment.chapterId,
      className: assessment.className || 'Class 9',
      subject: assessment.subjectName || 'Physics',
      chapter: `Chapter ${assessment.chapterNumber}: ${assessment.chapterTitle}`,
      topic:
        activeQuiz?.customPrompt ||
        topicBreakdown.map((t) => t.topic).slice(0, 3).join(', '),
      difficulty: 'AI-Calibrated',
      questionType: 'MCQs',
      questions: questionReview,
      totalQuestions,
      correctCount,
      unansweredCount,
      score: correctCount,
      totalMarks: totalQuestions,
      percentage,
      timeTakenSeconds: Number(dto.timeTakenSeconds) || 0,
      learningLevel,
      topicBreakdown,
      strongTopics,
      weakTopics,
      customPrompt: activeQuiz?.customPrompt || '',
      aiFeedback,
      recommendedLectures,
      previousScore: baselineScore,
      improvementDelta: deltaFromBaseline,
      sourceType: 'PERSONALIZED_PRACTICE',
    } as any);

    const updatedHistory = [
      ...(Array.isArray(assessment.improvementHistory)
        ? assessment.improvementHistory
        : []),
      {
        attemptId: String(savedAttempt._id),
        date: new Date(),
        score: percentage,
        type: 'PERSONALIZED_PRACTICE',
        topicsTested: topicBreakdown.map((t) => t.topic),
        deltaFromBaseline,
      },
    ];

    assessment.personalizedAttemptsCount =
      (Number(assessment.personalizedAttemptsCount) || 0) + 1;
    assessment.improvementHistory = updatedHistory;
    if (newMissed.length > 0) {
      assessment.incorrectQuestionSummary = [
        ...newMissed,
        ...(assessment.incorrectQuestionSummary || []),
      ].slice(0, 15);
    }
    await assessment.save();

    for (const t of topicBreakdown) {
      const mappedStatus =
        t.status === 'Strong'
          ? 'Strong'
          : t.status === 'Needs Improvement'
            ? 'Moderate'
            : 'Weak';
      try {
        await this.weaknessModel.findOneAndUpdate(
          {
            userId: sId,
            subject: assessment.subjectName || 'Physics',
            chapter: `Chapter ${assessment.chapterNumber}: ${assessment.chapterTitle}`,
            topic: t.topic,
          },
          {
            $set: {
              className: assessment.className || 'Class 9',
              accuracy: t.percentage,
              questionsAttempted: t.total,
              correctCount: t.correct,
              wrongCount: Math.max(0, t.total - t.correct),
              status: mappedStatus,
              priorityScore: Math.max(0, 100 - t.percentage),
            },
          },
          { upsert: true, new: true },
        );
      } catch {
        // non-blocking
      }
    }

    return {
      attemptId: String(savedAttempt._id),
      percentage,
      correctCount,
      incorrectCount,
      unansweredCount,
      totalQuestions,
      baselineScore,
      deltaFromBaseline,
      topicBreakdown,
      strongTopics,
      needsImprovementTopics,
      weakTopics,
      aiFeedback,
      recommendedLectures,
      questionReview,
      improvementHistory: updatedHistory,
    };
  }
}