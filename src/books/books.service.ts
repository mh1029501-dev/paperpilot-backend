import {
  BadRequestException,
  Injectable,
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

interface ExtractedChapter {
  number: number;
  title: string;
  rawText: string;
  pageRange: string;
}

@Injectable()
export class BooksService {
  constructor(
    private gemini: GeminiService,
    @InjectModel(Book.name) private bookModel: Model<BookDocument>,
    @InjectModel(ClassLevel.name) private classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(Chapter.name) private chapterModel: Model<ChapterDocument>,
    @InjectModel(RecordedLecture.name)
    private lectureModel: Model<RecordedLectureDocument>,
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
  ) {}

  private sanitizeVideoLinks(raw: any): { title: string; url: string; duration?: string }[] {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item, idx) => {
        if (typeof item === 'string') {
          const url = item.trim();
          return url ? { title: `Lecture Video ${idx + 1}`, url, duration: '' } : null;
        }
        const url = String(item?.url || '').trim();
        if (!url) return null;
        return {
          title: String(item?.title || '').trim() || `Lecture Video ${idx + 1}`,
          url,
          duration: String(item?.duration || '').trim(),
        };
      })
      .filter(Boolean) as { title: string; url: string; duration?: string }[];
  }

  private sanitizeResources(raw: any): { title: string; url: string; type?: string }[] {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item, idx) => {
        if (typeof item === 'string') {
          const url = item.trim();
          return url ? { title: `Study Resource ${idx + 1}`, url, type: 'LINK' } : null;
        }
        const url = String(item?.url || '').trim();
        if (!url) return null;
        return {
          title: String(item?.title || '').trim() || `Study Resource ${idx + 1}`,
          url,
          type: String(item?.type || 'NOTES').trim().toUpperCase(),
        };
      })
      .filter(Boolean) as { title: string; url: string; type?: string }[];
  }

  private serializeBook(b: any, stats?: { total: number; analyzed: number; approved: number }) {
    return {
      id: b._id.toString(),
      title: b.title,
      bookType: b.bookType === 'OLD' ? 'OLD' : 'NEW',
      author: b.author || '',
      board: b.board || b.author || '',
      semester: b.semester || '',
      academicYear: b.academicYear || b.edition || '',
      edition: b.edition || b.academicYear || '',
      description: b.description || '',
      coverImageUrl: b.coverImageUrl || '',
      fullPlaylistUrl: b.fullPlaylistUrl || '',
      fullPlaylistTitle: b.fullPlaylistTitle || '',
      classId: b.classId?._id?.toString() || b.classId?.toString() || '',
      className: b.classId?.name || '',
      subjectId: b.subjectId?._id?.toString() || b.subjectId?.toString() || '',
      subjectName: b.subjectId?.name || '',
      pdfUrl: b.pdfUrl || '',
      cloudinaryPublicId: b.cloudinaryPublicId || '',
      originalFileName: b.originalFileName || '',
      fileSizeBytes: b.fileSizeBytes || 0,
      totalPages: b.totalPages || 0,
      totalChapters: stats ? stats.total : b.totalChapters || 0,
      analyzedChapters: stats ? stats.analyzed : 0,
      approvedChapters: stats ? stats.approved : 0,
      approvedChaptersCount: stats ? stats.approved : 0,
      extractionStatus: b.extractionStatus || 'PENDING',
      extractionError: b.extractionError || '',
      isPublished: Boolean(b.isPublished),
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    };
  }

  // Metadata for dropdowns (Classes 9th-12th, Subjects per Class, Chapters per Subject)
  async getMeta(): Promise<any> {
    const [classes, subjects, chapters] = await Promise.all([
      this.classModel.find({ isActive: true }).sort({ order: 1 }).lean(),
      this.subjectModel.find({ isActive: true }).sort({ name: 1 }).lean(),
      this.chapterModel.find().sort({ order: 1, number: 1 }).lean(),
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
                order: ch.order || ch.number,
                title: ch.title,
                bookId: ch.bookId ? ch.bookId.toString() : null,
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
    bookType?: string;
    semester?: string;
    academicYear?: string;
  }): Promise<any> {
    const query: any = {};
    if (filters.classId && Types.ObjectId.isValid(filters.classId)) {
      query.classId = new Types.ObjectId(filters.classId);
    }
    if (filters.subjectId && Types.ObjectId.isValid(filters.subjectId)) {
      query.subjectId = new Types.ObjectId(filters.subjectId);
    }
    if (filters.bookType && ['NEW', 'OLD'].includes(filters.bookType.toUpperCase())) {
      query.bookType = filters.bookType.toUpperCase();
    }
    if (filters.semester?.trim()) {
      query.semester = new RegExp(filters.semester.trim(), 'i');
    }
    if (filters.academicYear?.trim()) {
      query.academicYear = new RegExp(filters.academicYear.trim(), 'i');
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
      .select('bookId analysisStatus isAnalysisPublished')
      .lean();

    const statsMap = new Map<
      string,
      { total: number; analyzed: number; approved: number }
    >();
    for (const ch of chapters as any[]) {
      const key = ch.bookId?.toString();
      if (!key) continue;
      const cur = statsMap.get(key) || { total: 0, analyzed: 0, approved: 0 };
      cur.total += 1;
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
          analyzed: 0,
          approved: 0,
        };
        return this.serializeBook(b, stats);
      }),
    };
  }

  async createBook(userId: string, body: any): Promise<any> {
    if (!body?.title?.trim()) {
      throw new BadRequestException('Book title is required.');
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

    const pdfUrl = String(body.pdfUrl || '').trim();
    const board = String(body.board || body.author || '').trim();
    const academicYear = String(body.academicYear || body.edition || '').trim();
    const bookType =
      String(body.bookType || 'NEW').toUpperCase() === 'OLD' ? 'OLD' : 'NEW';

    const created = await this.bookModel.create({
      title: body.title.trim(),
      bookType,
      author: String(body.author || board).trim(),
      board,
      semester: String(body.semester || '').trim(),
      academicYear,
      edition: String(body.edition || academicYear).trim(),
      description: String(body.description || '').trim(),
      coverImageUrl: String(body.coverImageUrl || '').trim(),
      fullPlaylistUrl: String(body.fullPlaylistUrl || '').trim(),
      fullPlaylistTitle: String(body.fullPlaylistTitle || '').trim(),
      classId: new Types.ObjectId(body.classId),
      subjectId: new Types.ObjectId(body.subjectId),
      pdfUrl,
      cloudinaryPublicId: String(body.cloudinaryPublicId || '').trim(),
      originalFileName: String(body.originalFileName || '').trim(),
      fileSizeBytes: Number(body.fileSizeBytes || 0),
      extractionStatus: 'PENDING',
      isPublished:
        body.isPublished !== undefined ? Boolean(body.isPublished) : true,
      uploadedBy: Types.ObjectId.isValid(userId)
        ? new Types.ObjectId(userId)
        : null,
    });

    if (pdfUrl) {
      await this.subjectModel.findByIdAndUpdate(body.subjectId, {
        bookPdfUrl: pdfUrl,
      });
    }

    return { ok: true, book: created };
  }

  async updateBook(bookId: string, body: any): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }

    const update: any = {};
    if (body.title !== undefined) update.title = String(body.title).trim();
    if (body.bookType !== undefined) {
      update.bookType =
        String(body.bookType).toUpperCase() === 'OLD' ? 'OLD' : 'NEW';
    }
    if (body.author !== undefined) update.author = String(body.author).trim();
    if (body.board !== undefined) {
      update.board = String(body.board).trim();
      if (body.author === undefined) update.author = update.board;
    }
    if (body.semester !== undefined)
      update.semester = String(body.semester).trim();
    if (body.academicYear !== undefined) {
      update.academicYear = String(body.academicYear).trim();
      if (body.edition === undefined) update.edition = update.academicYear;
    }
    if (body.edition !== undefined)
      update.edition = String(body.edition).trim();
    if (body.description !== undefined)
      update.description = String(body.description).trim();
    if (body.coverImageUrl !== undefined)
      update.coverImageUrl = String(body.coverImageUrl).trim();
    if (body.fullPlaylistUrl !== undefined)
      update.fullPlaylistUrl = String(body.fullPlaylistUrl).trim();
    if (body.fullPlaylistTitle !== undefined)
      update.fullPlaylistTitle = String(body.fullPlaylistTitle).trim();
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

  // ===== PDF TEXT EXTRACTION & CHAPTER SPLITTING =====
  private splitPdfTextIntoChapters(
    fullText: string,
    existingSubjectChapters: any[],
  ): ExtractedChapter[] {
    const normalized = (fullText || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n');

    if (normalized.trim().length < 150) {
      if (existingSubjectChapters.length > 0) {
        return existingSubjectChapters.map((ch: any) => ({
          number: ch.number,
          title: ch.title,
          rawText: ch.rawText || '',
          pageRange: '',
        }));
      }
      return [];
    }

    const lines = normalized.split('\n');
    const headingRegex =
      /^\s*(?:unit|chapter|lesson)\s*[-:.#]?\s*(\d{1,2})\b(?:\s*[:.\-–—]\s*(.*))?$/i;

    const rawMatches: {
      lineIdx: number;
      charOffset: number;
      number: number;
      title: string;
    }[] = [];

    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      const match = line.match(headingRegex);
      if (match && line.length <= 120) {
        const chNum = parseInt(match[1], 10);
        if (chNum >= 1 && chNum <= 35) {
          let title = (match[2] || '').trim();
          if (!title) {
            for (let j = i + 1; j <= Math.min(i + 3, lines.length - 1); j++) {
              const nextLine = lines[j].trim();
              if (
                nextLine &&
                nextLine.length >= 3 &&
                nextLine.length <= 100 &&
                !headingRegex.test(nextLine) &&
                !/^\d+$/.test(nextLine)
              ) {
                title = nextLine;
                break;
              }
            }
          }
          title = title.replace(/\.{2,}\s*\d+\s*$/, '').trim();
          rawMatches.push({
            lineIdx: i,
            charOffset: offset,
            number: chNum,
            title: title || `Chapter ${chNum}`,
          });
        }
      }
      offset += lines[i].length + 1;
    }

    const bestByNumber = new Map<
      number,
      { number: number; title: string; start: number; end: number; len: number }
    >();

    for (let i = 0; i < rawMatches.length; i++) {
      const cur = rawMatches[i];
      const next = rawMatches[i + 1];
      const start = cur.charOffset;
      const end = next ? next.charOffset : normalized.length;
      const len = end - start;

      const prev = bestByNumber.get(cur.number);
      if (!prev || len > prev.len) {
        bestByNumber.set(cur.number, {
          number: cur.number,
          title: cur.title,
          start,
          end,
          len,
        });
      }
    }

    const validDetected = Array.from(bestByNumber.values())
      .filter((c) => c.len >= 300)
      .sort((a, b) => a.number - b.number);

    if (validDetected.length >= 2) {
      return validDetected.map((c) => ({
        number: c.number,
        title: c.title,
        rawText: normalized.slice(c.start, c.end).trim().slice(0, 30000),
        pageRange: '',
      }));
    }

    if (existingSubjectChapters.length > 0) {
      const chunkSize = Math.ceil(
        normalized.length / existingSubjectChapters.length,
      );
      return existingSubjectChapters.map((ch: any, idx: number) => ({
        number: ch.number,
        title: ch.title,
        rawText: normalized
          .slice(idx * chunkSize, (idx + 1) * chunkSize)
          .trim()
          .slice(0, 30000),
        pageRange: '',
      }));
    }

    const count = Math.max(1, Math.min(15, Math.ceil(normalized.length / 8000)));
    const chunkSize = Math.ceil(normalized.length / count);
    const fallback: ExtractedChapter[] = [];
    for (let i = 0; i < count; i++) {
      fallback.push({
        number: i + 1,
        title: `Chapter ${i + 1}`,
        rawText: normalized
          .slice(i * chunkSize, (i + 1) * chunkSize)
          .trim()
          .slice(0, 30000),
        pageRange: '',
      });
    }
    return fallback;
  }

  async extractChaptersFromBook(bookId: string): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }

    const book = await this.bookModel.findById(bookId);
    if (!book) throw new NotFoundException('Book not found.');
    if (!book.pdfUrl) {
      throw new BadRequestException(
        'This book has no PDF uploaded yet. Upload a PDF first or add chapters manually.',
      );
    }

    try {
      const pdfRes = await fetch(book.pdfUrl);
      if (!pdfRes.ok) {
        throw new Error(
          `Could not download PDF from storage (HTTP ${pdfRes.status}).`,
        );
      }
      const arrayBuf = await pdfRes.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const pdfParse = require('pdf-parse/lib/pdf-parse.js');
      const parsed = await pdfParse(buffer);

      const fullText: string = parsed?.text || '';
      const totalPages: number = parsed?.numpages || 0;

      const existingSubjectChapters = await this.chapterModel
        .find({ subjectId: book.subjectId })
        .sort({ order: 1, number: 1 })
        .lean();

      const extracted = this.splitPdfTextIntoChapters(
        fullText,
        existingSubjectChapters,
      );

      if (extracted.length === 0) {
        book.totalPages = totalPages;
        book.extractionStatus = 'FAILED';
        book.extractionError =
          'No selectable text found in PDF (it may be a scanned image PDF). You can still add chapters manually.';
        await book.save();
        return {
          ok: false,
          message: book.extractionError,
          totalPages,
          chapters: [],
        };
      }

      const savedChapters: any[] = [];
      for (const item of extracted) {
        const existing = await this.chapterModel.findOne({
          bookId: book._id,
          number: item.number,
        });

        if (existing) {
          existing.bookId = book._id;
          if (item.title && item.title !== `Chapter ${item.number}`) {
            existing.title = item.title;
          }
          if (item.rawText) {
            existing.rawText = item.rawText;
          }
          if (item.pageRange) {
            existing.pageRange = item.pageRange;
          }
          if (!existing.order) existing.order = item.number;
          await existing.save();
          savedChapters.push(existing);
        } else {
          const created = await this.chapterModel.create({
            number: item.number,
            order: item.number,
            title: item.title,
            subjectId: book.subjectId,
            bookId: book._id,
            rawText: item.rawText,
            pageRange: item.pageRange,
            topics: [item.title],
            importantTopics: [],
            analysisStatus: 'PENDING',
            isAnalysisPublished: false,
          });
          savedChapters.push(created);
        }
      }

      book.totalPages = totalPages;
      book.totalChapters = savedChapters.length;
      book.extractionStatus = 'EXTRACTED';
      book.extractionError =
        fullText.trim().length < 150
          ? 'Scanned PDF detected: linked syllabus chapters. Add chapter text before AI analysis if needed.'
          : '';
      await book.save();

      return {
        ok: true,
        message: `Extracted ${savedChapters.length} chapters from ${totalPages} pages!`,
        totalPages,
        totalChapters: savedChapters.length,
        warning: book.extractionError || null,
        chapters: savedChapters.map((c: any) => ({
          id: c._id.toString(),
          number: c.number,
          order: c.order || c.number,
          title: c.title,
          rawTextLength: (c.rawText || '').length,
          analysisStatus: c.analysisStatus || 'PENDING',
          isAnalysisPublished: Boolean(c.isAnalysisPublished),
        })),
      };
    } catch (err: any) {
      book.extractionStatus = 'FAILED';
      book.extractionError = err?.message || 'PDF extraction failed.';
      await book.save();
      throw new BadRequestException(book.extractionError);
    }
  }

  // ===== ADMIN BOOK CHAPTERS CRUD, REORDER & AI ANALYSIS =====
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

    let chapters = await this.chapterModel
      .find({ bookId: book._id })
      .sort({ order: 1, number: 1, createdAt: 1 })
      .lean();

    if (chapters.length === 0) {
      chapters = await this.chapterModel
        .find({ subjectId: book.subjectId, bookId: null })
        .sort({ order: 1, number: 1, createdAt: 1 })
        .lean();
    }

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
      book: this.serializeBook(book),
      chapters: chapters.map((ch: any) => ({
        id: ch._id.toString(),
        number: ch.number,
        order: ch.order || ch.number,
        title: ch.title,
        description: ch.description || '',
        overview: ch.overview || '',
        pdfUrl: ch.pdfUrl || '',
        notesUrl: ch.notesUrl || '',
        videoLinks: Array.isArray(ch.videoLinks) ? ch.videoLinks : [],
        resources: Array.isArray(ch.resources) ? ch.resources : [],
        rawText: ch.rawText || '',
        rawTextLength: (ch.rawText || '').length,
        pageRange: ch.pageRange || '',
        importantTopics: ch.importantTopics || [],
        aiAnalysis: ch.aiAnalysis || null,
        analysisStatus: ch.analysisStatus || 'PENDING',
        isAnalysisPublished: Boolean(ch.isAnalysisPublished),
        analyzedAt: ch.analyzedAt || null,
        approvedAt: ch.approvedAt || null,
        lecturesCount:
          (lectureCountMap.get(ch._id.toString()) || 0) +
          (Array.isArray(ch.videoLinks) ? ch.videoLinks.length : 0),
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
    const chOrder = Number(body.order || existingCount + 1);

    const videoLinks = this.sanitizeVideoLinks(body.videoLinks);
    if (body.youtubeUrl?.trim() && videoLinks.length === 0) {
      videoLinks.push({
        title: `${body.title.trim()} — Video Lecture`,
        url: String(body.youtubeUrl).trim(),
        duration: '',
      });
    }
    const resources = this.sanitizeResources(body.resources);

    const created = await this.chapterModel.create({
      number: chNum,
      order: chOrder,
      title: body.title.trim(),
      description: String(body.description || '').trim(),
      overview: String(body.overview || body.description || '').trim(),
      pdfUrl: String(body.pdfUrl || '').trim(),
      notesUrl: String(body.notesUrl || '').trim(),
      videoLinks,
      resources,
      subjectId: book.subjectId,
      bookId: book._id,
      rawText: String(body.rawText || '').trim(),
      pageRange: String(body.pageRange || '').trim(),
      topics: [body.title.trim()],
      analysisStatus: 'PENDING',
      isAnalysisPublished: false,
    });

    book.totalChapters = await this.chapterModel.countDocuments({
      bookId: book._id,
    });
    await book.save();

    return { ok: true, chapter: created };
  }

  async updateChapter(
    bookId: string,
    chapterId: string,
    body: any,
  ): Promise<any> {
    if (!Types.ObjectId.isValid(bookId) || !Types.ObjectId.isValid(chapterId)) {
      throw new BadRequestException('Invalid bookId or chapterId.');
    }

    const chapter = await this.chapterModel.findById(chapterId);
    if (!chapter) throw new NotFoundException('Chapter not found.');

    chapter.bookId = new Types.ObjectId(bookId);
    if (body.number !== undefined && body.number !== '') {
      chapter.number = Number(body.number);
    }
    if (body.order !== undefined && body.order !== '') {
      chapter.order = Number(body.order);
    }
    if (body.title !== undefined) {
      const t = String(body.title).trim();
      if (!t) throw new BadRequestException('Chapter title cannot be empty.');
      chapter.title = t;
    }
    if (body.description !== undefined) {
      chapter.description = String(body.description).trim();
    }
    if (body.overview !== undefined) {
      chapter.overview = String(body.overview).trim();
    }
    if (body.pdfUrl !== undefined) {
      chapter.pdfUrl = String(body.pdfUrl).trim();
    }
    if (body.notesUrl !== undefined) {
      chapter.notesUrl = String(body.notesUrl).trim();
    }
    if (body.videoLinks !== undefined) {
      chapter.videoLinks = this.sanitizeVideoLinks(body.videoLinks);
    }
    if (body.resources !== undefined) {
      chapter.resources = this.sanitizeResources(body.resources);
    }
    if (body.rawText !== undefined) {
      chapter.rawText = String(body.rawText);
    }
    if (body.pageRange !== undefined) {
      chapter.pageRange = String(body.pageRange).trim();
    }

    await chapter.save();
    return { ok: true, chapter };
  }

  async deleteChapter(bookId: string, chapterId: string): Promise<any> {
    if (!Types.ObjectId.isValid(bookId) || !Types.ObjectId.isValid(chapterId)) {
      throw new BadRequestException('Invalid bookId or chapterId.');
    }

    const deleted = await this.chapterModel.findByIdAndDelete(chapterId);
    if (!deleted) throw new NotFoundException('Chapter not found.');

    const total = await this.chapterModel.countDocuments({
      bookId: new Types.ObjectId(bookId),
    });
    await this.bookModel.findByIdAndUpdate(bookId, { totalChapters: total });

    return { ok: true, message: 'Chapter deleted successfully.' };
  }

  async reorderChapters(
    bookId: string,
    orderedChapterIds: string[],
  ): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }
    if (!Array.isArray(orderedChapterIds) || orderedChapterIds.length === 0) {
      throw new BadRequestException('orderedChapterIds array is required.');
    }

    const ops = orderedChapterIds
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id, idx) => ({
        updateOne: {
          filter: { _id: new Types.ObjectId(id) },
          update: {
            $set: {
              order: idx + 1,
              bookId: new Types.ObjectId(bookId),
            },
          },
        },
      }));

    if (ops.length > 0) {
      await this.chapterModel.bulkWrite(ops);
    }

    return { ok: true, message: 'Chapter order updated!' };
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
      `Textbook: ${book.title} (${book.classId?.name || ''} ${book.subjectId?.name || ''})\nChapter ${chapter.number}: ${chapter.title}\nDescription: ${chapter.description || chapter.overview || ''}\nTopics: ${(chapter.topics || []).join(', ')}`;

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

  // ===== STUDENT BOOKS DASHBOARD =====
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
    const chapters = await this.chapterModel
      .find({ bookId: { $in: bookIds } })
      .select('bookId analysisStatus isAnalysisPublished')
      .lean();

    const statsMap = new Map<
      string,
      { total: number; analyzed: number; approved: number }
    >();
    for (const ch of chapters as any[]) {
      const key = ch.bookId?.toString();
      if (!key) continue;
      const cur = statsMap.get(key) || { total: 0, analyzed: 0, approved: 0 };
      cur.total += 1;
      if (ch.analysisStatus === 'DRAFT' || ch.analysisStatus === 'APPROVED') {
        cur.analyzed += 1;
      }
      if (ch.analysisStatus === 'APPROVED' && ch.isAnalysisPublished) {
        cur.approved += 1;
      }
      statsMap.set(key, cur);
    }

    return {
      activeClassName: profile?.className || 'Class 9',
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
        const stats = statsMap.get(b._id.toString()) || {
          total: b.totalChapters || 0,
          analyzed: 0,
          approved: 0,
        };
        return this.serializeBook(b, stats);
      }),
    };
  }

  async getStudentBookDetail(bookId: string): Promise<any> {
    if (!Types.ObjectId.isValid(bookId)) {
      throw new BadRequestException('Invalid book ID.');
    }

    const book: any = await this.bookModel
      .findOne({ _id: bookId, isPublished: true })
      .populate('classId', 'name')
      .populate('subjectId', 'name')
      .lean();
    if (!book) throw new NotFoundException('Book not found.');

    let chapters = await this.chapterModel
      .find({ bookId: book._id })
      .sort({ order: 1, number: 1, createdAt: 1 })
      .lean();

    if (chapters.length === 0) {
      chapters = await this.chapterModel
        .find({ subjectId: book.subjectId, bookId: null })
        .sort({ order: 1, number: 1, createdAt: 1 })
        .lean();
    }

    const chapterIds = chapters.map((c: any) => c._id);
    const lectures = await this.lectureModel
      .find({ chapterId: { $in: chapterIds }, isPublished: true })
      .select('chapterId title youtubeUrl videoUrl videoSource duration instructor')
      .lean();

    const lecturesByChapter = new Map<string, any[]>();
    for (const l of lectures as any[]) {
      const k = l.chapterId.toString();
      const arr = lecturesByChapter.get(k) || [];
      arr.push({
        id: l._id.toString(),
        title: l.title,
        youtubeUrl: l.youtubeUrl || '',
        videoUrl: l.videoUrl || '',
        videoSource: l.videoSource || 'YOUTUBE',
        duration: l.duration || '25:00',
        instructor: l.instructor || 'PaperPilot Faculty',
        hasVideoLink: Boolean(l.youtubeUrl || l.videoUrl),
      });
      lecturesByChapter.set(k, arr);
    }

    return {
      book: this.serializeBook(book),
      chapters: chapters.map((ch: any) => {
        const chLectures = lecturesByChapter.get(ch._id.toString()) || [];
        const videoLinks = Array.isArray(ch.videoLinks) ? ch.videoLinks : [];
        const resources = Array.isArray(ch.resources) ? ch.resources : [];
        return {
          id: ch._id.toString(),
          number: ch.number,
          order: ch.order || ch.number,
          title: ch.title,
          description: ch.description || '',
          overview: ch.overview || '',
          pdfUrl: ch.pdfUrl || '',
          notesUrl: ch.notesUrl || '',
          videoLinks,
          resources,
          pageRange: ch.pageRange || '',
          importantTopics: ch.importantTopics || [],
          hasApprovedAnalysis: Boolean(
            ch.isAnalysisPublished && ch.aiAnalysis,
          ),
          isAnalysisPublished: Boolean(ch.isAnalysisPublished),
          analysisStatus: ch.analysisStatus || 'PENDING',
          lectures: chLectures,
          lecturesCount: chLectures.length + videoLinks.length,
          lecturesWithVideoCount:
            chLectures.filter((l) => l.hasVideoLink).length + videoLinks.length,
        };
      }),
    };
  }

  async getStudentChapterLearning(
    bookId: string,
    chapterId: string,
  ): Promise<any> {
    if (!Types.ObjectId.isValid(bookId) || !Types.ObjectId.isValid(chapterId)) {
      throw new BadRequestException('Invalid bookId or chapterId.');
    }

    const [book, chapter, lectures] = await Promise.all([
      this.bookModel
        .findOne({ _id: bookId, isPublished: true })
        .populate('classId', 'name')
        .populate('subjectId', 'name')
        .lean(),
      this.chapterModel.findById(chapterId).lean(),
      this.lectureModel
        .find({ chapterId: new Types.ObjectId(chapterId), isPublished: true })
        .sort({ createdAt: 1 })
        .lean(),
    ]);

    if (!book) throw new NotFoundException('Book not found.');
    if (!chapter) throw new NotFoundException('Chapter not found.');

    const b: any = book;
    const ch: any = chapter;

    return {
      book: this.serializeBook(b),
      chapter: {
        id: ch._id.toString(),
        number: ch.number,
        order: ch.order || ch.number,
        title: ch.title,
        description: ch.description || '',
        overview: ch.overview || '',
        pdfUrl: ch.pdfUrl || '',
        notesUrl: ch.notesUrl || '',
        videoLinks: Array.isArray(ch.videoLinks) ? ch.videoLinks : [],
        resources: Array.isArray(ch.resources) ? ch.resources : [],
        importantTopics: ch.importantTopics || [],
        hasApprovedAnalysis: Boolean(ch.isAnalysisPublished && ch.aiAnalysis),
        aiAnalysis: ch.isAnalysisPublished ? ch.aiAnalysis : null,
      },
      lectures: lectures.map((l: any) => ({
        id: l._id.toString(),
        title: l.title,
        description: l.description || '',
        youtubeUrl: l.youtubeUrl || '',
        videoUrl: l.videoUrl || '',
        videoSource: l.videoSource || 'YOUTUBE',
        playlistUrl: l.playlistUrl || '',
        duration: l.duration || '25:00',
        instructor: l.instructor || 'PaperPilot Faculty',
        notes: l.notes || '',
        hasVideoLink: Boolean(l.youtubeUrl || l.videoUrl || l.playlistUrl),
      })),
    };
  }
}