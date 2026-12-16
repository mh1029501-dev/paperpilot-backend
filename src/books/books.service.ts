import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Book,
  BookDocument,
  Chapter,
  ChapterDocument,
  ClassLevel,
  ClassLevelDocument,
  RecordedLecture,
  RecordedLectureDocument,
  StudentProfile,
  StudentProfileDocument,
  Subject,
  SubjectDocument,
} from '../schemas/schemas';
import { GeminiService } from '../ai/gemini.service';
import { TextbookSyncService } from '../study-assistant/textbook-sync.service';

@Injectable()
export class BooksService {
  private readonly logger = new Logger(BooksService.name);

  constructor(
    private gemini: GeminiService,
    private textbookSync: TextbookSyncService,
    @InjectModel(Book.name) private bookModel: Model<BookDocument>,
    @InjectModel(ClassLevel.name) private classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(Chapter.name) private chapterModel: Model<ChapterDocument>,
    @InjectModel(RecordedLecture.name)
    private lectureModel: Model<RecordedLectureDocument>,
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
  ) { }

  // Metadata for dropdowns (Dynamic Class 9-12, Subjects per Class, Synced Chapters)
  async getMeta(): Promise<any> {
    const [classes, subjects, chapters] = await Promise.all([
      this.classModel.find({ isActive: true }).sort({ order: 1 }).lean(),
      this.subjectModel.find({ isActive: true }).sort({ name: 1 }).lean(),
      this.chapterModel.find().sort({ number: 1 }).lean(),
    ]);

    return {
      classes: classes.map((c: any) => ({
        id: c._id.toString(),
        name: c.name,
        subtitle: c.subtitle || '',
        order: c.order || 1,
        subjects: subjects
          .filter((s: any) => s.classId.toString() === c._id.toString())
          .map((s: any) => ({
            id: s._id.toString(),
            name: s.name,
            description: s.description || '',
            bookPdfUrl: s.bookPdfUrl || '',
            chapters: chapters
              .filter((ch: any) => ch.subjectId.toString() === s._id.toString())
              .map((ch: any) => ({
                id: ch._id.toString(),
                number: ch.number,
                title: ch.title,
                bookId: ch.bookId ? ch.bookId.toString() : null,
                startPdfPage: ch.startPdfPage || 0,
                endPdfPage: ch.endPdfPage || 0,
                analysisStatus: ch.analysisStatus || 'PENDING',
                isAnalysisPublished: Boolean(ch.isAnalysisPublished),
              })),
          })),
      })),
    };
  }

  // ===== ADMIN BOOKS CRUD =====
  async getAdminBooks(filters: {
    classId?: string;
    subjectId?: string;
  }): Promise<any> {
    const query: any = {};
    if (filters.classId && Types.ObjectId.isValid(filters.classId)) {
      query.classId = new Types.ObjectId(filters.classId);
    }
    if (filters.subjectId && Types.ObjectId.isValid(filters.subjectId)) {
      query.subjectId = new Types.ObjectId(filters.subjectId);
    }

    const books = await this.bookModel
      .find(query)
      .populate('classId', 'name')
      .populate('subjectId', 'name')
      .sort({ createdAt: -1 })
      .lean();

    const bookIds = books.map((b: any) => b._id);
    const chapters = await this.chapterModel
      .find({ bookId: { $in: bookIds } })
      .select('bookId analysisStatus isAnalysisPublished startPdfPage')
      .lean();

    const statsMap = new Map<
      string,
      { total: number; synced: number; analyzed: number; approved: number }
    >();
    for (const ch of chapters as any[]) {
      const key = ch.bookId?.toString();
      if (!key) continue;
      const cur = statsMap.get(key) || {
        total: 0,
        synced: 0,
        analyzed: 0,
        approved: 0,
      };
      cur.total += 1;
      if (Number(ch.startPdfPage) > 0) cur.synced += 1;
      if (ch.analysisStatus === 'DRAFT' || ch.analysisStatus === 'APPROVED') {
        cur.analyzed += 1;
      }
      if (ch.analysisStatus === 'APPROVED' && ch.isAnalysisPublished) {
        cur.approved += 1;
      }
      statsMap.set(key, cur);
    }

    return {
      books: books.map((b: any) => {
        const id = b._id.toString();
        const stats = statsMap.get(id) || {
          total: b.totalChapters || 0,
          synced: 0,
          analyzed: 0,
          approved: 0,
        };
        return {
          id,
          title: b.title,
          author: b.author || '',
          edition: b.edition || '',
          description: b.description || '',
          classId: b.classId?._id?.toString() || b.classId?.toString() || '',
          className: b.classId?.name || '',
          subjectId:
            b.subjectId?._id?.toString() || b.subjectId?.toString() || '',
          subjectName: b.subjectId?.name || '',
          pdfUrl: b.pdfUrl,
          cloudinaryPublicId: b.cloudinaryPublicId || '',
          originalFileName: b.originalFileName || '',
          fileSizeBytes: b.fileSizeBytes || 0,
          totalPages: b.totalPages || 0,
          totalChapters: stats.total,
          syncedChapters: stats.synced,
          analyzedChapters: stats.analyzed,
          approvedChapters: stats.approved,
          extractionStatus: b.extractionStatus || 'PENDING',
          extractionError: b.extractionError || '',
          processingStatus: b.processingStatus || 'UPLOADED',
          processingProgress: b.processingProgress || 0,
          isPublished: Boolean(b.isPublished),
          createdAt: b.createdAt,
        };
      }),
    };
  }

  async createBook(userId: string, body: any): Promise<any> {
    if (!body?.title?.trim()) {
      throw new BadRequestException('Book title is required.');
    }
    if (!body?.pdfUrl?.trim()) {
      throw new BadRequestException('Book PDF URL is required.');
    }
    if (
      !Types.ObjectId.isValid(body.classId) ||
      !Types.ObjectId.isValid(body.subjectId)
    ) {
      throw new BadRequestException('Valid classId and subjectId are required.');
    }

    const cls = await this.classModel.findById(body.classId).lean();
    const subj = await this.subjectModel.findById(body.subjectId).lean();
    if (!cls || !subj) {
      throw new NotFoundException('Selected class or subject not found.');
    }

    const created = await this.bookModel.create({
      title: body.title.trim(),
      author: (body.author || '').trim(),
      edition: (body.edition || '').trim(),
      description: (body.description || '').trim(),
      classId: new Types.ObjectId(body.classId),
      subjectId: new Types.ObjectId(body.subjectId),
      boardId:
        body.boardId && Types.ObjectId.isValid(body.boardId)
          ? new Types.ObjectId(body.boardId)
          : null,
      pdfUrl: body.pdfUrl.trim(),
      cloudinaryPublicId: (body.cloudinaryPublicId || '').trim(),
      originalFileName: (body.originalFileName || '').trim(),
      fileSizeBytes: Number(body.fileSizeBytes || 0),
      extractionStatus: 'PENDING',
      isPublished:
        body.isPublished !== undefined ? Boolean(body.isPublished) : true,
      uploadedBy: Types.ObjectId.isValid(userId)
        ? new Types.ObjectId(userId)
        : null,
    });

    await this.subjectModel.findByIdAndUpdate(body.subjectId, {
      bookPdfUrl: body.pdfUrl.trim(),
    });

    // Automatically sync real chapters & PDF page ranges for every newly uploaded Class 9-12 book!
    let autoSyncResult: any = null;
    try {
      autoSyncResult = await this.textbookSync.syncBookFromUploadedPdf(
        created._id.toString(),
        { force: true },
      );
    } catch (err: any) {
      this.logger.warn(
        `Auto-sync on upload deferred for ${created._id}: ${err?.message || err}`,
      );
    }

    const refreshed = await this.bookModel.findById(created._id).lean();
    return {
      ok: true,
      book: refreshed || created,
      autoSync: autoSyncResult,
    };
  }

  async updateBook(bookId: string, body: any): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }

    const existing = await this.bookModel.findById(bookId).lean();
    if (!existing) throw new NotFoundException('Book not found.');

    const update: any = {};
    if (body.title !== undefined) update.title = String(body.title).trim();
    if (body.author !== undefined) update.author = String(body.author).trim();
    if (body.edition !== undefined) update.edition = String(body.edition).trim();
    if (body.description !== undefined)
      update.description = String(body.description).trim();
    if (body.pdfUrl !== undefined) update.pdfUrl = String(body.pdfUrl).trim();
    if (body.cloudinaryPublicId !== undefined)
      update.cloudinaryPublicId = String(body.cloudinaryPublicId).trim();
    if (body.originalFileName !== undefined)
      update.originalFileName = String(body.originalFileName).trim();
    if (body.isPublished !== undefined)
      update.isPublished = Boolean(body.isPublished);
    if (body.classId && Types.ObjectId.isValid(body.classId))
      update.classId = new Types.ObjectId(body.classId);
    if (body.subjectId && Types.ObjectId.isValid(body.subjectId))
      update.subjectId = new Types.ObjectId(body.subjectId);

    const updated = await this.bookModel.findByIdAndUpdate(bookId, update, {
      new: true,
    });
    if (!updated) throw new NotFoundException('Book not found.');

    if (update.pdfUrl && updated.subjectId) {
      await this.subjectModel.findByIdAndUpdate(updated.subjectId, {
        bookPdfUrl: update.pdfUrl,
      });

      // If PDF URL changed, automatically re-sync chapters from the new PDF!
      if (update.pdfUrl !== existing.pdfUrl) {
        try {
          await this.textbookSync.syncBookFromUploadedPdf(bookId, {
            force: true,
          });
        } catch (err: any) {
          this.logger.warn(
            `Auto-resync on PDF update deferred: ${err?.message || err}`,
          );
        }
      }
    }

    return { ok: true, book: updated };
  }

  async deleteBook(bookId: string): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }
    const deleted = await this.bookModel.findByIdAndDelete(bookId);
    if (!deleted) throw new NotFoundException('Book not found.');

    await this.chapterModel.updateMany(
      { bookId: deleted._id },
      { $set: { bookId: null } },
    );

    return { ok: true, message: 'Book deleted successfully.' };
  }

  // Unified real PDF TOC + Page-Range extraction (replaces broken legacy seeded fallback!)
  async extractChaptersFromBook(bookId: string): Promise<any> {
    const syncRes = await this.textbookSync.syncBookFromUploadedPdf(bookId, {
      force: true,
    });
    return {
      ok: true,
      message: `Synced ${syncRes.totalChapters} real chapters from ${syncRes.totalPages} PDF pages!`,
      totalPages: syncRes.totalPages,
      totalChapters: syncRes.totalChapters,
      detachedStaleChapters: syncRes.detachedStaleChapters,
      chapters: syncRes.chapters,
    };
  }

  // ===== ADMIN BOOK CHAPTERS (STRICTLY BOOK-ISOLATED) =====
  async getAdminBookChapters(bookId: string): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }

    const book: any = await this.bookModel
      .findById(bookId)
      .populate('classId', 'name')
      .populate('subjectId', 'name')
      .lean();
    if (!book) throw new NotFoundException('Book not found.');

    // STRICT BOOK ISOLATION: Query { bookId } ONLY so stale subject chapters NEVER mix in!
    const chapters = await this.chapterModel
      .find({ bookId: book._id })
      .sort({ number: 1, startPdfPage: 1 })
      .lean();

    const chapterIds = chapters.map((c: any) => c._id);
    const lectures = await this.lectureModel
      .find({ chapterId: { $in: chapterIds } })
      .select('chapterId title youtubeUrl videoUrl isPublished')
      .lean();

    const lectureCountMap = new Map<string, number>();
    for (const l of lectures as any[]) {
      const k = l.chapterId.toString();
      lectureCountMap.set(k, (lectureCountMap.get(k) || 0) + 1);
    }

    return {
      book: {
        id: book._id.toString(),
        title: book.title,
        classId: book.classId?._id?.toString() || '',
        className: book.classId?.name || '',
        subjectId: book.subjectId?._id?.toString() || '',
        subjectName: book.subjectId?.name || '',
        pdfUrl: book.pdfUrl,
        totalPages: book.totalPages || 0,
        extractionStatus: book.extractionStatus || 'PENDING',
        extractionError: book.extractionError || '',
      },
      chapters: chapters.map((ch: any) => ({
        id: ch._id.toString(),
        number: ch.number,
        title: ch.title,
        overview: ch.overview || '',
        rawText: ch.rawText || '',
        rawTextLength: (ch.rawText || '').length,
        pageRange: ch.pageRange || '',
        startPdfPage: ch.startPdfPage || 0,
        endPdfPage: ch.endPdfPage || 0,
        printedStartPage: ch.printedStartPage || 0,
        printedEndPage: ch.printedEndPage || 0,
        importantTopics: ch.importantTopics || [],
        aiAnalysis: ch.aiAnalysis || null,
        analysisStatus: ch.analysisStatus || 'PENDING',
        isAnalysisPublished: Boolean(ch.isAnalysisPublished),
        analyzedAt: ch.analyzedAt || null,
        approvedAt: ch.approvedAt || null,
        lecturesCount: lectureCountMap.get(ch._id.toString()) || 0,
      })),
    };
  }

  async addManualChapter(bookId: string, body: any): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }
    const book = await this.bookModel.findById(bookId);
    if (!book) throw new NotFoundException('Book not found.');

    if (!body?.title?.trim()) {
      throw new BadRequestException('Chapter title is required.');
    }

    const existingCount = await this.chapterModel.countDocuments({
      bookId: book._id,
    });
    const chNum = Number(body.number || existingCount + 1);
    const startPdf = Number(body.startPdfPage || 0);
    const endPdf = Number(body.endPdfPage || startPdf || 0);

    const created = await this.chapterModel.create({
      number: chNum,
      title: body.title.trim(),
      subjectId: book.subjectId,
      bookId: book._id,
      rawText: (body.rawText || '').trim(),
      pageRange:
        (body.pageRange || '').trim() ||
        (startPdf > 0 ? `PDF p.${startPdf}–${endPdf}` : ''),
      startPdfPage: startPdf,
      endPdfPage: endPdf,
      printedStartPage: Number(body.printedStartPage || startPdf || 0),
      printedEndPage: Number(body.printedEndPage || endPdf || 0),
      totalChapterPages: startPdf > 0 ? Math.max(1, endPdf - startPdf + 1) : 0,
      topics: [body.title.trim()],
      analysisStatus: 'PENDING',
      isAnalysisPublished: false,
    } as any);

    book.totalChapters = await this.chapterModel.countDocuments({
      bookId: book._id,
    });
    await book.save();

    return { ok: true, chapter: created };
  }

  async analyzeChapter(
    bookId: string,
    chapterId: string,
    force = false,
  ): Promise<any> {
    if (!Types.ObjectId.isValid(bookId) || !Types.ObjectId.isValid(chapterId)) {
      throw new BadRequestException('Invalid bookId or chapterId.');
    }

    const book: any = await this.bookModel
      .findById(bookId)
      .populate('classId', 'name')
      .populate('subjectId', 'name')
      .lean();
    if (!book) throw new NotFoundException('Book not found.');

    const chapter = await this.chapterModel.findById(chapterId);
    if (!chapter) throw new NotFoundException('Chapter not found.');

    if (chapter.aiAnalysis && !force) {
      return {
        ok: true,
        cached: true,
        message: 'Loaded existing AI analysis from database.',
        chapter,
      };
    }

    const chapterText =
      (chapter.rawText || '').trim() ||
      `Textbook: ${book.title} (${book.classId?.name || ''} ${book.subjectId?.name || ''})\nChapter ${chapter.number}: ${chapter.title}\nOverview: ${chapter.overview || ''}\nTopics: ${(chapter.topics || []).join(', ')}`;

    const aiResult = await this.gemini.analyzeBookChapter({
      className: book.classId?.name || 'Class 9',
      subjectName: book.subjectId?.name || 'English',
      bookTitle: book.title,
      chapterNumber: chapter.number,
      chapterTitle: chapter.title,
      chapterText,
    });

    chapter.bookId = new Types.ObjectId(bookId);
    chapter.overview = aiResult.overview || chapter.overview;
    chapter.importantTopics = aiResult.importantTopics;
    chapter.aiAnalysis = aiResult;
    chapter.analysisStatus = 'DRAFT';
    chapter.isAnalysisPublished = false;
    chapter.analyzedAt = new Date();
    await chapter.save();

    return {
      ok: true,
      cached: false,
      message: 'AI analysis generated and saved as DRAFT for admin review.',
      chapter,
    };
  }

  async updateChapterAnalysis(
    userId: string,
    bookId: string,
    chapterId: string,
    body: any,
  ): Promise<any> {
    if (!Types.ObjectId.isValid(bookId) || !Types.ObjectId.isValid(chapterId)) {
      throw new BadRequestException('Invalid bookId or chapterId.');
    }

    const chapter = await this.chapterModel.findById(chapterId);
    if (!chapter) throw new NotFoundException('Chapter not found.');

    if (body.title !== undefined) chapter.title = String(body.title).trim();
    if (body.rawText !== undefined) chapter.rawText = String(body.rawText);
    if (body.overview !== undefined) chapter.overview = String(body.overview);

    if (body.aiAnalysis !== undefined) {
      chapter.aiAnalysis = body.aiAnalysis;
      if (Array.isArray(body.aiAnalysis?.importantTopics)) {
        chapter.importantTopics = body.aiAnalysis.importantTopics;
      }
      if (typeof body.aiAnalysis?.overview === 'string') {
        chapter.overview = body.aiAnalysis.overview;
      }
    }

    if (body.approve === true || body.analysisStatus === 'APPROVED') {
      chapter.analysisStatus = 'APPROVED';
      chapter.isAnalysisPublished =
        body.isAnalysisPublished !== undefined
          ? Boolean(body.isAnalysisPublished)
          : true;
      chapter.approvedAt = new Date();
      chapter.approvedBy = Types.ObjectId.isValid(userId)
        ? new Types.ObjectId(userId)
        : null;
    } else if (body.isAnalysisPublished !== undefined) {
      chapter.isAnalysisPublished = Boolean(body.isAnalysisPublished);
      if (!chapter.isAnalysisPublished && chapter.analysisStatus === 'APPROVED') {
        chapter.analysisStatus = 'DRAFT';
      }
    }

    await chapter.save();
    return { ok: true, chapter };
  }

  // ===== STUDENT BOOKS DASHBOARD (DYNAMIC CLASS 9-12) =====
  async getStudentBooks(
    userId: string,
    filters: { classId?: string; subjectId?: string },
  ): Promise<any> {
    const [classes, subjects, books, profile] = await Promise.all([
      this.classModel.find({ isActive: true }).sort({ order: 1 }).lean(),
      this.subjectModel.find({ isActive: true }).sort({ name: 1 }).lean(),
      this.bookModel
        .find({
          isPublished: true,
          ...(filters.classId && Types.ObjectId.isValid(filters.classId)
            ? { classId: new Types.ObjectId(filters.classId) }
            : {}),
          ...(filters.subjectId && Types.ObjectId.isValid(filters.subjectId)
            ? { subjectId: new Types.ObjectId(filters.subjectId) }
            : {}),
        })
        .populate('classId', 'name')
        .populate('subjectId', 'name')
        .sort({ createdAt: -1 })
        .lean(),
      this.profileModel.findOne({ userId }).lean(),
    ]);

    const bookIds = books.map((b: any) => b._id);
    const chapterStats = await this.chapterModel.aggregate([
      { $match: { bookId: { $in: bookIds } } },
      {
        $group: {
          _id: '$bookId',
          total: { $sum: 1 },
          approved: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$isAnalysisPublished', true] },
                    { $ne: ['$aiAnalysis', null] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);
    const chStatMap = new Map<string, { total: number; approved: number }>();
    for (const s of chapterStats) {
      chStatMap.set(String(s._id), { total: s.total, approved: s.approved });
    }

    return {
      defaultClassName: profile?.className || 'Class 9',
      classes: classes.map((c: any) => ({
        id: c._id.toString(),
        name: c.name,
        subtitle: c.subtitle || '',
        subjects: subjects
          .filter((s: any) => s.classId.toString() === c._id.toString())
          .map((s: any) => ({
            id: s._id.toString(),
            name: s.name,
            description: s.description || '',
          })),
      })),
      books: books.map((b: any) => {
        const st = chStatMap.get(b._id.toString()) || {
          total: b.totalChapters || 0,
          approved: 0,
        };
        return {
          id: b._id.toString(),
          title: b.title,
          author: b.author || '',
          edition: b.edition || '',
          description: b.description || '',
          classId: b.classId?._id?.toString() || '',
          className: b.classId?.name || '',
          subjectId: b.subjectId?._id?.toString() || '',
          subjectName: b.subjectId?.name || '',
          pdfUrl: b.pdfUrl,
          totalPages: b.totalPages || 0,
          totalChapters: st.total,
          chaptersCount: st.total,
          approvedChaptersCount: st.approved,
          extractionStatus: b.extractionStatus || 'PENDING',
        };
      }),
    };
  }

  async getStudentBookDetail(bookId: string): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }

    // Use unified single-source chapters so Books Viewer, Quiz Generator & AI Study Assistant NEVER mismatch!
    const unified = await this.textbookSync.getUnifiedBookChapters(bookId, {
      autoSyncIfMissing: true,
    });

    const bId = new Types.ObjectId(bookId);
    const rawChapters = await this.chapterModel
      .find({ bookId: bId })
      .sort({ number: 1, startPdfPage: 1 })
      .lean();
    const rawMap = new Map<string, any>(
      rawChapters.map((c: any) => [c._id.toString(), c]),
    );

    const chaptersWithLectures = await Promise.all(
      unified.chapters.map(async (ch: any) => {
        const raw = rawMap.get(ch.id);
        const matchedLectures = await this.textbookSync.findMatchedLectures({
          className: unified.book.className,
          subjectName: unified.book.subjectName,
          bookId: unified.book.id,
          chapterId: ch.id,
          chapterNumber: ch.number,
          chapterTitle: ch.title,
        });
        return {
          ...ch,
          importantTopics: raw?.importantTopics || ch.topics || [],
          hasApprovedAnalysis: Boolean(
            raw?.isAnalysisPublished && raw?.aiAnalysis,
          ),
          isAnalysisPublished: Boolean(raw?.isAnalysisPublished),
          analysisStatus: raw?.analysisStatus || 'PENDING',
          lecturesCount: matchedLectures.length,
          lecturesWithVideoCount: matchedLectures.length,
        };
      }),
    );

    return {
      book: unified.book,
      chapters: chaptersWithLectures,
    };
  }

  async getStudentChapterLearning(
    bookId: string,
    chapterId: string,
  ): Promise<any> {
    if (!Types.ObjectId.isValid(bookId) || !Types.ObjectId.isValid(chapterId)) {
      throw new BadRequestException('Invalid bookId or chapterId.');
    }

    const [book, chapter] = await Promise.all([
      this.bookModel
        .findOne({ _id: bookId, isPublished: true })
        .populate('classId', 'name')
        .populate('subjectId', 'name')
        .lean(),
      this.chapterModel.findById(chapterId).lean(),
    ]);

    if (!book) throw new NotFoundException('Book not found.');
    if (!chapter) throw new NotFoundException('Chapter not found.');

    const b: any = book;
    const ch: any = chapter;
    const bounds = this.textbookSync.resolveChapterBounds(ch, b);

    // Fetch dynamically matched recorded lectures from BOTH SubjectPlaylist and RecordedLecture!
    const matchedLectures = await this.textbookSync.findMatchedLectures({
      className: b.classId?.name || '',
      subjectName: b.subjectId?.name || '',
      bookId: b._id.toString(),
      chapterId: ch._id.toString(),
      chapterNumber: ch.number,
      chapterTitle: ch.title,
    });

    return {
      book: {
        id: b._id.toString(),
        title: b.title,
        className: b.classId?.name || '',
        subjectName: b.subjectId?.name || '',
        pdfUrl: b.pdfUrl,
        totalPages: b.totalPages || 0,
      },
      chapter: {
        id: ch._id.toString(),
        number: ch.number,
        title: ch.title,
        overview: ch.overview || '',
        startPdfPage: bounds.startPdfPage,
        endPdfPage: bounds.endPdfPage,
        printedStartPage: bounds.printedStartPage,
        printedEndPage: bounds.printedEndPage,
        pageRange:
          ch.pageRange ||
          `PDF p.${bounds.startPdfPage}–${bounds.endPdfPage} (Book p.${bounds.printedStartPage}–${bounds.printedEndPage})`,
        importantTopics: ch.importantTopics || ch.topics || [],
        hasApprovedAnalysis: Boolean(ch.isAnalysisPublished && ch.aiAnalysis),
        aiAnalysis: ch.isAnalysisPublished ? ch.aiAnalysis : null,
      },
      lectures: matchedLectures.map((l: any) => ({
        id: l.id,
        title: l.title,
        description: l.matchReason || '',
        youtubeUrl: l.youtubeUrl || '',
        videoUrl: '',
        videoSource: 'YOUTUBE',
        playlistUrl: l.linkType === 'complete_playlist' ? l.youtubeUrl : '',
        duration: l.duration || '',
        instructor: l.instructor || 'PaperPilot Faculty',
        linkType: l.linkType || 'chapter_wise',
        hasVideoLink: Boolean(l.youtubeUrl),
      })),
    };
  }
}