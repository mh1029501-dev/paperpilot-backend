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
    EducationBoard,
    EducationBoardDocument,
    RecordedLecture,
    RecordedLectureDocument,
    StudentProfile,
    StudentProfileDocument,
    Subject,
    SubjectDocument,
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
} from '../textbook-quiz/textbook-quiz.schema';
import {
    TextbookChunk,
    TextbookChunkDocument,
    TextbookExercise,
    TextbookExerciseDocument,
} from './study-assistant.schema';

const SUPPORTED_CLASSES = ['Class 9', 'Class 10', 'Class 11', 'Class 12'];

@Injectable()
export class TextbookSyncService {
    private readonly logger = new Logger(TextbookSyncService.name);
    private readonly pdfBufferCache = new Map<
        string,
        { buffer: Buffer; expiresAt: number }
    >();

    constructor(
        private readonly gemini: GeminiService,
        @InjectModel(Book.name) private bookModel: Model<BookDocument>,
        @InjectModel(Chapter.name) private chapterModel: Model<ChapterDocument>,
        @InjectModel(ClassLevel.name)
        private classModel: Model<ClassLevelDocument>,
        @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
        @InjectModel(EducationBoard.name)
        private boardModel: Model<EducationBoardDocument>,
        @InjectModel(RecordedLecture.name)
        private lectureModel: Model<RecordedLectureDocument>,
        @InjectModel(StudentProfile.name)
        private profileModel: Model<StudentProfileDocument>,
        @InjectModel(SubjectPlaylist.name)
        private playlistModel: Model<SubjectPlaylistDocument>,
        @InjectModel(TextbookPage.name)
        private pageModel: Model<TextbookPageDocument>,
        @InjectModel(TextbookTopic.name)
        private topicModel: Model<TextbookTopicDocument>,
        @InjectModel(TextbookChunk.name)
        private chunkModel: Model<TextbookChunkDocument>,
        @InjectModel(TextbookExercise.name)
        private exerciseModel: Model<TextbookExerciseDocument>,
    ) { }

    toObjectId(id: string, label: string): Types.ObjectId {
        if (!id || !Types.ObjectId.isValid(id)) {
            throw new BadRequestException(`Invalid ${label} ID.`);
        }
        return new Types.ObjectId(id);
    }

    cleanLabel(raw: string): string {
        return String(raw || '')
            .replace(
                /^\s*(?:chapter|unit|lesson)?\s*\d+(?:\.\d+)*\s*[:.\-–—)]*\s*/i,
                '',
            )
            .replace(/\s+/g, ' ')
            .trim();
    }

    normalizeForMatch(raw: string): string {
        return String(raw || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    normalizeClassName(raw: string): string {
        const clean = String(raw || '').trim();
        const match = clean.match(/(\d+)/);
        if (match && ['9', '10', '11', '12'].includes(match[1])) {
            return `Class ${match[1]}`;
        }
        return clean;
    }

    resolveChapterBounds(
        chapter: any,
        book: any,
    ): {
        startPdfPage: number;
        endPdfPage: number;
        printedStartPage: number;
        printedEndPage: number;
    } {
        let startPdf = Number(chapter?.startPdfPage) || 0;
        let endPdf = Number(chapter?.endPdfPage) || 0;

        if ((!startPdf || !endPdf) && typeof chapter?.pageRange === 'string') {
            const m = chapter.pageRange.match(
                /pdf\s*p\.?\s*(\d+)\s*[-–—to]+\s*(\d+)/i,
            );
            if (m) {
                startPdf = Number(m[1]) || startPdf;
                endPdf = Number(m[2]) || endPdf;
            } else {
                const generic = chapter.pageRange.match(/(\d+)\s*[-–—to]+\s*(\d+)/i);
                if (generic) {
                    startPdf = Number(generic[1]) || startPdf;
                    endPdf = Number(generic[2]) || endPdf;
                }
            }
        }

        const totalPages = Number(book?.totalPages) || 0;
        startPdf = Math.max(1, startPdf || 1);
        endPdf = Math.max(
            startPdf,
            endPdf ||
            (totalPages > 0 ? Math.min(startPdf + 24, totalPages) : startPdf + 20),
        );
        if (totalPages > 0 && endPdf > totalPages) {
            endPdf = totalPages;
        }

        const printedStart = Number(chapter?.printedStartPage) || startPdf;
        const printedEnd =
            Number(chapter?.printedEndPage) ||
            printedStart + Math.max(0, endPdf - startPdf);

        return {
            startPdfPage: startPdf,
            endPdfPage: endPdf,
            printedStartPage: printedStart,
            printedEndPage: printedEnd,
        };
    }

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
                if (num >= 1 && num <= 700) return num;
            }
        }
        return null;
    }

    async getChapterPageTexts(
        bookId: string,
        startPdfPage: number,
        endPdfPage: number,
        maxChars = 14000,
    ): Promise<string> {
        try {
            const bId = this.toObjectId(bookId, 'book');
            const pages = await this.pageModel
                .find({
                    bookId: bId,
                    pdfPageNumber: { $gte: startPdfPage, $lte: endPdfPage },
                })
                .sort({ pdfPageNumber: 1 })
                .lean();

            return pages
                .filter((p: any) => String(p.text || '').trim().length > 20)
                .map(
                    (p: any) =>
                        `[PDF Page ${p.pdfPageNumber}${p.printedPageNumber ? ` | Book p.${p.printedPageNumber}` : ''}]\n${String(p.text || '').trim()}`,
                )
                .join('\n\n')
                .slice(0, maxChars);
        } catch {
            return '';
        }
    }

    async getPdfBuffer(bookId: string, pdfUrl: string): Promise<Buffer | null> {
        if (!pdfUrl) return null;
        const cached = this.pdfBufferCache.get(bookId);
        if (cached && Date.now() < cached.expiresAt) {
            return cached.buffer;
        }

        try {
            const res = await fetch(pdfUrl);
            if (!res.ok) {
                this.logger.warn(`PDF fetch failed HTTP ${res.status} for ${bookId}`);
                return null;
            }
            const buffer = Buffer.from(await res.arrayBuffer());
            if (this.pdfBufferCache.size > 4) {
                const oldestKey = this.pdfBufferCache.keys().next().value;
                if (oldestKey) this.pdfBufferCache.delete(oldestKey);
            }
            this.pdfBufferCache.set(bookId, {
                buffer,
                expiresAt: Date.now() + 3 * 60 * 1000,
            });
            return buffer;
        } catch (err: any) {
            this.logger.warn(`PDF download error: ${err?.message || err}`);
            return null;
        }
    }

    async slicePdfPagesBase64(
        bookId: string,
        pdfUrl: string,
        startPage: number,
        endPage: number,
        maxPages = 14,
    ): Promise<{
        inlineData: { mimeType: string; base64Data: string };
        actualStart: number;
        actualEnd: number;
        totalPages: number;
    } | null> {
        try {
            const pdfBuffer = await this.getPdfBuffer(bookId, pdfUrl);
            if (!pdfBuffer) return null;

            const srcDoc = await PDFDocument.load(pdfBuffer, {
                ignoreEncryption: true,
            });
            const totalPages = srcDoc.getPageCount();
            if (totalPages === 0) return null;

            const safeStart = Math.max(1, Math.min(startPage, totalPages));
            let safeEnd = Math.max(
                safeStart,
                Math.min(endPage, totalPages, safeStart + maxPages - 1),
            );

            const buildSlice = async (s: number, e: number) => {
                const indices: number[] = [];
                for (let p = s; p <= e; p++) indices.push(p - 1);
                const outDoc = await PDFDocument.create();
                const copied = await outDoc.copyPages(srcDoc, indices);
                copied.forEach((pg) => outDoc.addPage(pg));
                return outDoc.save();
            };

            let outBytes = await buildSlice(safeStart, safeEnd);
            while (outBytes.byteLength > 14 * 1024 * 1024 && safeEnd > safeStart) {
                safeEnd = Math.max(
                    safeStart,
                    safeStart + Math.floor((safeEnd - safeStart) / 2),
                );
                outBytes = await buildSlice(safeStart, safeEnd);
            }

            if (outBytes.byteLength > 16 * 1024 * 1024) {
                return null;
            }

            return {
                inlineData: {
                    mimeType: 'application/pdf',
                    base64Data: Buffer.from(outBytes).toString('base64'),
                },
                actualStart: safeStart,
                actualEnd: safeEnd,
                totalPages,
            };
        } catch (err: any) {
            this.logger.warn(`slicePdfPagesBase64 skipped: ${err?.message || err}`);
            return null;
        }
    }

    private async extractPdfTextPages(pdfBuffer: Buffer): Promise<{
        totalPages: number;
        pages: {
            pdfPageNumber: number;
            printedPageNumber: number | null;
            text: string;
            ocrUsed: boolean;
            charCount: number;
        }[];
    }> {
        let totalFromLib = 0;
        try {
            const doc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
            totalFromLib = doc.getPageCount();
        } catch {
            totalFromLib = 0;
        }

        const pages: {
            pdfPageNumber: number;
            printedPageNumber: number | null;
            text: string;
            ocrUsed: boolean;
            charCount: number;
        }[] = [];

        let numPagesFromParse = 0;
        try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const pdfParse = require('pdf-parse/lib/pdf-parse.js');
            let counter = 0;
            const parsed = await pdfParse(pdfBuffer, {
                pagerender: (pageData: any) =>
                    pageData.getTextContent().then((textContent: any) => {
                        counter += 1;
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
                        pages.push({
                            pdfPageNumber: counter,
                            printedPageNumber: this.extractPrintedPageNumber(cleaned),
                            text: cleaned,
                            ocrUsed: false,
                            charCount: cleaned.length,
                        });
                        return cleaned;
                    }),
            });
            numPagesFromParse = Number(parsed?.numpages || 0);
        } catch (err: any) {
            this.logger.warn(`pdf-parse warning: ${err?.message || err}`);
        }

        const totalPages = Math.max(totalFromLib, numPagesFromParse, pages.length);
        if (pages.length < totalPages) {
            for (let p = pages.length + 1; p <= totalPages; p++) {
                pages.push({
                    pdfPageNumber: p,
                    printedPageNumber: null,
                    text: '',
                    ocrUsed: false,
                    charCount: 0,
                });
            }
        }

        return { totalPages, pages };
    }

    // =========================================================================
    // 1. UNIFIED DYNAMIC CATALOG (ONLY ACTUALLY UPLOADED PUBLISHED TEXTBOOKS)
    // =========================================================================
    async getUnifiedCatalog(
        userId?: string,
        filters?: { className?: string; boardId?: string },
    ) {
        const [books, boards, profile, chapterCounts, topicCounts, exerciseCounts] =
            await Promise.all([
                this.bookModel
                    .find({
                        isPublished: true,
                        pdfUrl: { $exists: true, $nin: ['', null] },
                    })
                    .populate('classId', 'name order subtitle')
                    .populate('subjectId', 'name description')
                    .populate('boardId', 'name shortName')
                    .sort({ createdAt: -1 })
                    .lean(),
                this.boardModel.find({ isActive: true }).sort({ name: 1 }).lean(),
                userId && Types.ObjectId.isValid(userId)
                    ? this.profileModel
                        .findOne({ userId: new Types.ObjectId(userId) })
                        .lean()
                    : null,
                this.chapterModel.aggregate([
                    { $match: { bookId: { $ne: null } } },
                    {
                        $group: {
                            _id: '$bookId',
                            count: { $sum: 1 },
                            syncedCount: {
                                $sum: {
                                    $cond: [{ $gt: ['$startPdfPage', 0] }, 1, 0],
                                },
                            },
                        },
                    },
                ]),
                this.topicModel.aggregate([
                    { $group: { _id: '$bookId', count: { $sum: 1 } } },
                ]),
                this.exerciseModel.aggregate([
                    { $group: { _id: '$bookId', count: { $sum: 1 } } },
                ]),
            ]);

        const chMap = new Map<string, { count: number; syncedCount: number }>();
        for (const r of chapterCounts) {
            chMap.set(String(r._id), { count: r.count, syncedCount: r.syncedCount });
        }
        const tpMap = new Map<string, number>();
        for (const r of topicCounts) tpMap.set(String(r._id), r.count);
        const exMap = new Map<string, number>();
        for (const r of exerciseCounts) exMap.set(String(r._id), r.count);

        const classGroups = new Map<
            string,
            { classId: string; className: string; order: number; books: any[] }
        >();

        for (const b of books as any[]) {
            const clsName = this.normalizeClassName(b.classId?.name || '');
            const subjName = String(b.subjectId?.name || '').trim();
            if (!clsName || !subjName) continue;

            if (
                filters?.className &&
                this.normalizeClassName(filters.className) !== clsName
            ) {
                continue;
            }
            if (
                filters?.boardId &&
                b.boardId &&
                String(b.boardId._id || b.boardId) !== String(filters.boardId)
            ) {
                continue;
            }

            const bId = b._id.toString();
            const chInfo = chMap.get(bId) || { count: 0, syncedCount: 0 };
            const topicsCount = tpMap.get(bId) || 0;
            const exercisesCount = exMap.get(bId) || 0;
            const orderIdx = SUPPORTED_CLASSES.indexOf(clsName);

            if (!classGroups.has(clsName)) {
                classGroups.set(clsName, {
                    classId: b.classId?._id?.toString() || clsName,
                    className: clsName,
                    order: orderIdx >= 0 ? orderIdx + 1 : b.classId?.order || 99,
                    books: [],
                });
            }

            classGroups.get(clsName)!.books.push({
                id: bId,
                bookId: bId,
                title: b.title,
                author: b.author || '',
                edition: b.edition || '',
                classId: b.classId?._id?.toString() || '',
                className: clsName,
                subjectId: b.subjectId?._id?.toString() || '',
                subjectName: subjName,
                boardId: b.boardId?._id?.toString() || '',
                boardName: b.boardId?.shortName || b.boardId?.name || 'All Boards',
                pdfUrl: b.pdfUrl || '',
                totalPages: b.totalPages || 0,
                totalChapters: chInfo.count || b.totalChapters || 0,
                syncedChaptersCount: chInfo.syncedCount,
                topicsCount,
                exercisesCount,
                extractionStatus: b.extractionStatus || 'PENDING',
                processingStatus: (b as any).processingStatus || 'UPLOADED',
                processingProgress: (b as any).processingProgress || 0,
                isSyncedWithPdf: chInfo.syncedCount > 0,
                isReadyForStudy: chInfo.count > 0 || Boolean(b.pdfUrl),
            });
        }

        const classes = Array.from(classGroups.values())
            .filter((c) => c.books.length > 0)
            .sort((a, b) => a.order - b.order)
            .map((c) => {
                const subjectMap = new Map<string, any[]>();
                for (const bk of c.books) {
                    const arr = subjectMap.get(bk.subjectName) || [];
                    arr.push(bk);
                    subjectMap.set(bk.subjectName, arr);
                }
                return {
                    classId: c.classId,
                    className: c.className,
                    booksCount: c.books.length,
                    books: c.books.sort((a, b) =>
                        a.subjectName.localeCompare(b.subjectName),
                    ),
                    subjects: Array.from(subjectMap.entries())
                        .sort(([a], [b]) => a.localeCompare(b))
                        .map(([subjectName, sBooks]) => ({
                            subjectId: sBooks[0]?.subjectId || subjectName,
                            subjectName,
                            bookId: sBooks[0]?.id || '',
                            bookTitle: sBooks[0]?.title || '',
                            books: sBooks,
                        })),
                };
            });

        const profileClass = this.normalizeClassName(
            (profile as any)?.className || '',
        );
        const hasProfileClass = classes.some((c) => c.className === profileClass);

        return {
            defaultClassName: hasProfileClass
                ? profileClass
                : classes[0]?.className || 'Class 9',
            defaultBoardName: (profile as any)?.boardName || '',
            boards: boards.map((bd: any) => ({
                id: bd._id.toString(),
                name: bd.name,
                shortName: bd.shortName || bd.name,
            })),
            classes,
        };
    }

    // =========================================================================
    // 2. SINGLE-SOURCE BOOK CHAPTERS (STRICTLY BOOK-ISOLATED, AUTO-HEALS)
    // =========================================================================
    async getUnifiedBookChapters(
        bookId: string,
        options: { autoSyncIfMissing?: boolean } = { autoSyncIfMissing: true },
    ) {
        const bId = this.toObjectId(bookId, 'book');
        const book: any = await this.bookModel
            .findById(bId)
            .populate('classId', 'name')
            .populate('subjectId', 'name')
            .populate('boardId', 'name shortName')
            .lean();
        if (!book) throw new NotFoundException('Uploaded textbook not found.');

        let chapters: any[] = await this.chapterModel
            .find({ bookId: bId })
            .sort({ number: 1, startPdfPage: 1 })
            .lean();

        const hasValidPageRanges = chapters.some(
            (c) =>
                Number(c.startPdfPage) > 0 &&
                Number(c.endPdfPage) >= Number(c.startPdfPage),
        );

        if (
            options.autoSyncIfMissing &&
            book.pdfUrl &&
            (chapters.length === 0 || !hasValidPageRanges)
        ) {
            try {
                await this.syncBookFromUploadedPdf(bookId, { force: false });
                chapters = await this.chapterModel
                    .find({ bookId: bId })
                    .sort({ number: 1, startPdfPage: 1 })
                    .lean();
            } catch (err: any) {
                this.logger.warn(
                    `Auto-sync skipped for book ${bookId}: ${err?.message || err}`,
                );
            }
        }

        const chapterIds = chapters.map((c) => c._id);
        const [topics, chunkCounts, exerciseCounts] = await Promise.all([
            this.topicModel
                .find({ bookId: bId, chapterId: { $in: chapterIds } })
                .sort({ orderIndex: 1 })
                .select('-embedding')
                .lean(),
            this.chunkModel.aggregate([
                { $match: { bookId: bId, chapterId: { $in: chapterIds } } },
                { $group: { _id: '$chapterId', count: { $sum: 1 } } },
            ]),
            this.exerciseModel.aggregate([
                { $match: { bookId: bId, chapterId: { $in: chapterIds } } },
                { $group: { _id: '$chapterId', count: { $sum: 1 } } },
            ]),
        ]);

        const topicsByChapter = new Map<string, any[]>();
        for (const t of topics as any[]) {
            const k = t.chapterId.toString();
            const arr = topicsByChapter.get(k) || [];
            arr.push({
                id: t._id.toString(),
                topicName: this.cleanLabel(t.topicName) || t.topicName,
                subtopics: t.subtopics || [],
                startPdfPage: t.startPdfPage || 1,
                endPdfPage: t.endPdfPage || t.startPdfPage || 1,
                summary: t.summary || '',
                definitionsCount: (t.definitions || []).length,
                formulasCount: (t.formulas || []).length,
            });
            topicsByChapter.set(k, arr);
        }

        const chunkMap = new Map<string, number>();
        for (const c of chunkCounts) chunkMap.set(String(c._id), c.count);
        const exMap = new Map<string, number>();
        for (const e of exerciseCounts) exMap.set(String(e._id), e.count);

        return {
            book: {
                id: book._id.toString(),
                title: book.title,
                classId: book.classId?._id?.toString() || '',
                className: this.normalizeClassName(book.classId?.name || ''),
                subjectId: book.subjectId?._id?.toString() || '',
                subjectName: book.subjectId?.name || '',
                boardName: book.boardId?.shortName || book.boardId?.name || '',
                pdfUrl: book.pdfUrl || '',
                totalPages: book.totalPages || 0,
                totalChapters: chapters.length,
                extractionStatus: book.extractionStatus || 'PENDING',
                processingStatus: book.processingStatus || 'UPLOADED',
                processingProgress: book.processingProgress || 0,
                processingMessage: book.processingMessage || '',
            },
            chapters: chapters.map((ch: any) => {
                const bounds = this.resolveChapterBounds(ch, book);
                const cid = ch._id.toString();
                const extractedTopics = topicsByChapter.get(cid) || [];
                return {
                    id: cid,
                    _id: cid,
                    number: ch.number,
                    title: ch.title,
                    overview: ch.overview || '',
                    startPdfPage: bounds.startPdfPage,
                    endPdfPage: bounds.endPdfPage,
                    printedStartPage: bounds.printedStartPage,
                    printedEndPage: bounds.printedEndPage,
                    totalChapterPages: Math.max(
                        1,
                        bounds.endPdfPage - bounds.startPdfPage + 1,
                    ),
                    pageRange:
                        ch.pageRange ||
                        `PDF p.${bounds.startPdfPage}–${bounds.endPdfPage} (Book p.${bounds.printedStartPage}–${bounds.printedEndPage})`,
                    pageRangeVerified: Boolean(ch.pageRangeVerified),
                    topics:
                        extractedTopics.length > 0
                            ? extractedTopics.map((t) => t.topicName)
                            : (ch.topics || []).map((t: string) => this.cleanLabel(t) || t),
                    extractedTopics,
                    topicsCount: extractedTopics.length,
                    chunksCount: chunkMap.get(cid) || 0,
                    exercisesCount: exMap.get(cid) || 0,
                    topicsExtracted:
                        Boolean(ch.topicsExtracted) || extractedTopics.length > 0,
                    deepIndexed:
                        (chunkMap.get(cid) || 0) > 0 || (exMap.get(cid) || 0) > 0,
                };
            }),
        };
    }

    // =========================================================================
    // 3. REAL PDF TOC & CHAPTER SYNC (VISUAL TOC FIRST, ZERO HARDCODED SYLLABI)
    // =========================================================================
    async syncBookFromUploadedPdf(
        bookId: string,
        options: { force?: boolean } = {},
    ) {
        const bId = this.toObjectId(bookId, 'book');
        const book: any = await this.bookModel
            .findById(bId)
            .populate('classId', 'name')
            .populate('subjectId', 'name');
        if (!book) throw new NotFoundException('Uploaded textbook not found.');
        if (!book.pdfUrl) {
            throw new BadRequestException('Book PDF URL is missing.');
        }

        const className = this.normalizeClassName(book.classId?.name || 'Class 9');
        const subjectName = book.subjectId?.name || 'Subject';

        await this.bookModel.findByIdAndUpdate(bId, {
            $set: {
                processingStatus: 'EXTRACTING_PAGES',
                processingProgress: 12,
                processingMessage:
                    'Downloading uploaded PDF and reading real Table of Contents with AI Vision...',
                extractionError: '',
            } as any,
        });

        try {
            const pdfBuffer = await this.getPdfBuffer(bookId, book.pdfUrl);
            if (!pdfBuffer) {
                throw new Error(
                    'Could not download uploaded textbook PDF from storage.',
                );
            }

            const { totalPages, pages } = await this.extractPdfTextPages(pdfBuffer);
            if (totalPages === 0) {
                throw new Error('Uploaded textbook PDF contains 0 readable pages.');
            }

            const bulkOps = pages.map((p) => ({
                updateOne: {
                    filter: { bookId: bId, pdfPageNumber: p.pdfPageNumber },
                    update: {
                        $set: {
                            bookId: bId,
                            pdfPageNumber: p.pdfPageNumber,
                            printedPageNumber: p.printedPageNumber,
                            text: p.text,
                            ocrUsed: p.ocrUsed,
                            charCount: p.charCount,
                        },
                    },
                    upsert: true,
                },
            }));
            if (bulkOps.length > 0) {
                await this.pageModel.bulkWrite(bulkOps);
            }

            await this.bookModel.findByIdAndUpdate(bId, {
                $set: {
                    totalPages,
                    processingStatus: 'DETECTING_CHAPTERS',
                    processingProgress: 30,
                    processingMessage: `Extracted ${totalPages} pages. Visually verifying exact Table of Contents & chapter boundaries...`,
                } as any,
            });

            // Locate likely TOC pages via text scan, or default to PDF pages 1..12
            let tocStart = 1;
            let tocEnd = Math.min(12, totalPages);
            const tocTextMatch = pages.find(
                (p) =>
                    p.pdfPageNumber <= 20 &&
                    /\b(?:table\s+of\s+contents|contents|unit\s*1|chapter\s*1)\b/i.test(
                        p.text || '',
                    ) &&
                    /(?:unit|chapter)\s*2/i.test(p.text || ''),
            );
            if (tocTextMatch) {
                tocStart = Math.max(1, tocTextMatch.pdfPageNumber - 1);
                tocEnd = Math.min(totalPages, tocTextMatch.pdfPageNumber + 8);
            }

            let tocSlice = await this.slicePdfPagesBase64(
                bookId,
                book.pdfUrl,
                tocStart,
                tocEnd,
                12,
            );

            // If heavy images shrunk pages 1..12 down to only cover pages (e.g. 1..3), re-slice pages 3..10 so TOC is visible!
            if (tocSlice && tocSlice.actualEnd < 5 && totalPages >= 8) {
                const innerSlice = await this.slicePdfPagesBase64(
                    bookId,
                    book.pdfUrl,
                    3,
                    Math.min(10, totalPages),
                    8,
                );
                if (innerSlice) {
                    tocSlice = innerSlice;
                }
            }

            const digestLines = pages
                .map((p) => {
                    const limit = p.pdfPageNumber <= 18 ? 750 : 220;
                    const snippet = (p.text || '').replace(/\s+/g, ' ').slice(0, limit);
                    if (!snippet) {
                        return p.pdfPageNumber <= 14
                            ? `[PDF_PAGE ${p.pdfPageNumber}] [IMAGE/SCANNED - INSPECT ATTACHED PDF]`
                            : '';
                    }
                    return `[PDF_PAGE ${p.pdfPageNumber} | PRINTED ${p.printedPageNumber ?? '?'}] ${snippet}`;
                })
                .filter(Boolean)
                .join('\n')
                .slice(0, 52000);

            const systemInstruction = `You are a STRICT visual Table-of-Contents & Chapter Boundary Extractor for PaperPilot AI.
ABSOLUTE ANTI-HALLUCINATION RULES:
1. Extract ONLY the EXACT chapters literally printed in the Table of Contents / Chapter headings of THIS SPECIFIC uploaded PDF file.
2. NEVER guess or recall chapters from memory, old curriculum editions, or other classes/subjects!
   - Example: Do NOT assume Class 10 Computer Science has "Introduction to Programming" unless the attached PDF literally prints "Introduction to Programming" in its Table of Contents!
   - Do NOT mix Class 9 chapters into Class 10 or vice versa.
3. Visually inspect every page of the attached PDF slice (${tocSlice ? `PDF pages ${tocSlice.actualStart}–${tocSlice.actualEnd}` : 'text digest'}) to read the real Table of Contents and locate where Chapter/Unit 1 body begins.
4. Calculate exact offset: pdfPageOffset = (actual 1-indexed PDF page where Chapter 1 BODY starts) - (printed start page number of Chapter 1 in TOC).
5. Return EVERY real chapter with exact 1-indexed startPdfPage, endPdfPage, printedStartPage, printedEndPage within [1, ${totalPages}].
6. Exclude Cover, Preface, Table of Contents, Glossary, Index, and Bibliography from chapters.
7. Return STRICT JSON only.`;

            const prompt = `Book Title: "${book.title}"
Class: ${className}
Subject: ${subjectName}
Total PDF Pages: ${totalPages}

${tocSlice
                    ? `ATTACHED PDF SLICE: Exact PDF pages ${tocSlice.actualStart} to ${tocSlice.actualEnd} of THIS uploaded book (page 1 of attachment = original PDF page ${tocSlice.actualStart}). Read the REAL Table of Contents visually from these attached pages!`
                    : ''
                }

${digestLines ? `--- EXTRACTED TEXT DIGEST ---\n${digestLines}\n--- END DIGEST ---` : ''}

Return STRICT JSON:
{
  "tocFoundOnPdfPage": 4,
  "pdfPageOffset": 4,
  "chapters": [
    {
      "number": 1,
      "title": "EXACT verbatim chapter/unit title printed in THIS uploaded PDF",
      "printedStartPage": 1,
      "printedEndPage": 24,
      "startPdfPage": 5,
      "endPdfPage": 28
    }
  ]
}`;

            const aiRes = await this.gemini.generate({
                prompt,
                systemInstruction,
                inlineData: tocSlice ? tocSlice.inlineData : null,
                expectJson: true,
                modelRole: 'primary',
            });

            const rawChapters = Array.isArray(aiRes?.chapters) ? aiRes.chapters : [];
            if (rawChapters.length === 0) {
                throw new Error(
                    'AI could not detect a Table of Contents in this PDF. Please verify the PDF or add chapters manually.',
                );
            }

            const detectedOffset = Number.isFinite(Number(aiRes?.pdfPageOffset))
                ? Number(aiRes.pdfPageOffset)
                : 0;

            const cleanedChapters = rawChapters
                .map((c: any, idx: number) => {
                    const num = Number(c?.number) || idx + 1;
                    const title = String(c?.title || `Chapter ${num}`)
                        .replace(/^\s*(?:unit|chapter|lesson)\s*\d+\s*[:.\-–—)]?\s*/i, '')
                        .replace(/\.{2,}\s*\d+\s*$/, '')
                        .trim();

                    const printedStart = Math.max(
                        1,
                        Number(c?.printedStartPage) || Number(c?.startPdfPage) || 1,
                    );
                    let startPdf =
                        Number(c?.startPdfPage) || printedStart + detectedOffset;
                    startPdf = Math.max(1, Math.min(totalPages, Math.round(startPdf)));

                    let endPdf = Number(c?.endPdfPage) || 0;
                    if (!endPdf || endPdf < startPdf) {
                        const printedEnd = Number(c?.printedEndPage) || 0;
                        endPdf =
                            printedEnd >= printedStart
                                ? printedEnd + detectedOffset
                                : startPdf;
                    }
                    endPdf = Math.max(startPdf, Math.min(totalPages, Math.round(endPdf)));

                    const printedEnd = Math.max(
                        printedStart,
                        Number(c?.printedEndPage) ||
                        printedStart + Math.max(0, endPdf - startPdf),
                    );

                    return {
                        number: num,
                        title: title || `Chapter ${num}`,
                        startPdfPage: startPdf,
                        endPdfPage: endPdf,
                        printedStartPage: printedStart,
                        printedEndPage: printedEnd,
                    };
                })
                .sort(
                    (a: any, b: any) =>
                        a.number - b.number || a.startPdfPage - b.startPdfPage,
                );

            for (let i = 0; i < cleanedChapters.length; i++) {
                const cur = cleanedChapters[i];
                const next = cleanedChapters[i + 1];
                if (next) {
                    if (next.startPdfPage <= cur.startPdfPage) {
                        next.startPdfPage = Math.min(totalPages, cur.startPdfPage + 1);
                    }
                    cur.endPdfPage = Math.max(cur.startPdfPage, next.startPdfPage - 1);
                    cur.printedEndPage = Math.max(
                        cur.printedStartPage,
                        cur.printedStartPage + (cur.endPdfPage - cur.startPdfPage),
                    );
                } else {
                    cur.endPdfPage = Math.min(
                        totalPages,
                        Math.max(cur.endPdfPage, cur.startPdfPage),
                    );
                }
            }

            // Strictly scope by { bookId: bId, number } so legacy seeded subject chapters NEVER leak!
            const syncedChapterIds: Types.ObjectId[] = [];
            const savedChapters: any[] = [];
            const subjectObjId = book.subjectId?._id || book.subjectId;

            for (const det of cleanedChapters) {
                const chapterPages = pages.filter(
                    (p) =>
                        p.pdfPageNumber >= det.startPdfPage &&
                        p.pdfPageNumber <= det.endPdfPage,
                );
                const combinedRawText = chapterPages
                    .filter((p) => p.text.trim().length > 0)
                    .map((p) => `[PDF Page ${p.pdfPageNumber}]\n${p.text}`)
                    .join('\n\n')
                    .slice(0, 80000);

                const totalChapterPages = Math.max(
                    1,
                    det.endPdfPage - det.startPdfPage + 1,
                );
                const pageRangeLabel = `PDF p.${det.startPdfPage}–${det.endPdfPage} (Book p.${det.printedStartPage}–${det.printedEndPage})`;

                let existing = await this.chapterModel.findOne({
                    bookId: bId,
                    number: det.number,
                });

                const titleChanged =
                    existing &&
                    this.normalizeForMatch(existing.title) !==
                    this.normalizeForMatch(det.title);

                if (existing) {
                    existing.title = det.title;
                    existing.subjectId = subjectObjId;
                    existing.bookId = bId;
                    if (combinedRawText) {
                        existing.rawText = combinedRawText;
                    } else if (titleChanged || options.force) {
                        existing.rawText = '';
                    }
                    existing.pageRange = pageRangeLabel;
                    (existing as any).startPdfPage = det.startPdfPage;
                    (existing as any).endPdfPage = det.endPdfPage;
                    (existing as any).printedStartPage = det.printedStartPage;
                    (existing as any).printedEndPage = det.printedEndPage;
                    (existing as any).totalChapterPages = totalChapterPages;
                    if (titleChanged || options.force) {
                        (existing as any).topicsExtracted = false;
                        existing.topics = [];
                    }
                    await existing.save();
                } else {
                    existing = await this.chapterModel.create({
                        number: det.number,
                        title: det.title,
                        subjectId: subjectObjId,
                        bookId: bId,
                        rawText: combinedRawText,
                        pageRange: pageRangeLabel,
                        startPdfPage: det.startPdfPage,
                        endPdfPage: det.endPdfPage,
                        printedStartPage: det.printedStartPage,
                        printedEndPage: det.printedEndPage,
                        totalChapterPages,
                        topics: [],
                        importantTopics: [],
                        topicsExtracted: false,
                        analysisStatus: 'PENDING',
                        isAnalysisPublished: false,
                    } as any);
                }

                syncedChapterIds.push(existing._id as Types.ObjectId);
                savedChapters.push(existing);

                await this.pageModel.updateMany(
                    {
                        bookId: bId,
                        pdfPageNumber: { $gte: det.startPdfPage, $lte: det.endPdfPage },
                    },
                    { $set: { chapterId: existing._id } },
                );

                if (titleChanged || options.force) {
                    await Promise.all([
                        this.topicModel.deleteMany({ bookId: bId, chapterId: existing._id }),
                        this.chunkModel.deleteMany({ bookId: bId, chapterId: existing._id }),
                        this.exerciseModel.deleteMany({
                            bookId: bId,
                            chapterId: existing._id,
                        }),
                    ]);
                }
            }

            // DETACH any old/stale seeded chapters previously attached to this bookId!
            const staleChapters = await this.chapterModel
                .find({ bookId: bId, _id: { $nin: syncedChapterIds } })
                .select('_id')
                .lean();

            if (staleChapters.length > 0) {
                const staleIds = staleChapters.map((c: any) => c._id);
                await Promise.all([
                    this.chapterModel.updateMany(
                        { _id: { $in: staleIds } },
                        { $set: { bookId: null } },
                    ),
                    this.topicModel.deleteMany({
                        bookId: bId,
                        chapterId: { $in: staleIds },
                    }),
                    this.chunkModel.deleteMany({
                        bookId: bId,
                        chapterId: { $in: staleIds },
                    }),
                    this.exerciseModel.deleteMany({
                        bookId: bId,
                        chapterId: { $in: staleIds },
                    }),
                ]);
            }

            await this.bookModel.findByIdAndUpdate(bId, {
                $set: {
                    totalPages,
                    totalChapters: savedChapters.length,
                    extractionStatus: 'EXTRACTED',
                    extractionError: '',
                    processingStatus: 'EXTRACTING_TOPICS',
                    processingProgress: 45,
                    processingMessage: `Synced ${savedChapters.length} real chapters from ${totalPages} PDF pages. Ready for topic, exercise & embedding indexing.`,
                } as any,
            });

            return {
                ok: true,
                bookId: bId.toString(),
                totalPages,
                totalChapters: savedChapters.length,
                detachedStaleChapters: staleChapters.length,
                chapters: savedChapters.map((c: any) => ({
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
            await this.bookModel.findByIdAndUpdate(bId, {
                $set: {
                    extractionStatus: 'FAILED',
                    extractionError: err?.message || 'PDF sync failed.',
                    processingStatus: 'FAILED',
                    processingProgress: 0,
                    processingMessage: err?.message || 'PDF sync failed.',
                } as any,
            });
            throw new BadRequestException(err?.message || 'PDF chapter sync failed.');
        }
    }

    // =========================================================================
    // 4. DEEP CHAPTER INDEXING (TOPICS + EXERCISES + SEMANTIC EMBEDDINGS)
    // =========================================================================
    async syncChapterDeepIndex(
        bookId: string,
        chapterId: string,
        force = false,
    ) {
        const bId = this.toObjectId(bookId, 'book');
        const cId = this.toObjectId(chapterId, 'chapter');

        const [book, chapter] = await Promise.all([
            this.bookModel
                .findById(bId)
                .populate('classId', 'name')
                .populate('subjectId', 'name')
                .lean(),
            this.chapterModel.findById(cId),
        ]);

        if (!book) throw new NotFoundException('Uploaded textbook not found.');
        if (!chapter) throw new NotFoundException('Chapter not found.');

        const b: any = book;
        const className = this.normalizeClassName(b.classId?.name || 'Class 9');
        const subjectName = b.subjectId?.name || 'Subject';
        const bounds = this.resolveChapterBounds(chapter, b);

        if (!force) {
            const [existingChunks, existingExercises, existingTopics] =
                await Promise.all([
                    this.chunkModel.countDocuments({ bookId: bId, chapterId: cId }),
                    this.exerciseModel.countDocuments({ bookId: bId, chapterId: cId }),
                    this.topicModel.countDocuments({ bookId: bId, chapterId: cId }),
                ]);
            if (existingChunks > 0 && existingTopics > 0) {
                return {
                    ok: true,
                    cached: true,
                    bookId: bId.toString(),
                    chapterId: cId.toString(),
                    topicsCount: existingTopics,
                    chunksCount: existingChunks,
                    exercisesCount: existingExercises,
                };
            }
        }

        const chapterPages = await this.pageModel
            .find({
                bookId: bId,
                pdfPageNumber: { $gte: bounds.startPdfPage, $lte: bounds.endPdfPage },
            })
            .sort({ pdfPageNumber: 1 })
            .lean();

        const totalPagesInChapter = bounds.endPdfPage - bounds.startPdfPage + 1;
        const sliceRanges: Array<{ start: number; end: number }> = [];
        if (totalPagesInChapter <= 14) {
            sliceRanges.push({ start: bounds.startPdfPage, end: bounds.endPdfPage });
        } else {
            const mid =
                bounds.startPdfPage + Math.floor(totalPagesInChapter / 2) - 1;
            sliceRanges.push({ start: bounds.startPdfPage, end: mid });
            sliceRanges.push({ start: mid + 1, end: bounds.endPdfPage });
        }

        const processSlice = async (range: { start: number; end: number }) => {
            const slicePages = chapterPages.filter(
                (p: any) =>
                    p.pdfPageNumber >= range.start && p.pdfPageNumber <= range.end,
            );

            let pdfSlice: any = null;
            if (b.pdfUrl) {
                pdfSlice = await this.slicePdfPagesBase64(
                    bookId,
                    b.pdfUrl,
                    range.start,
                    range.end,
                    15,
                );
            }

            const textBlock = slicePages
                .filter((p: any) => (p.text || '').trim().length > 0)
                .map(
                    (p: any) =>
                        `[PDF_PAGE ${p.pdfPageNumber} | PRINTED ${p.printedPageNumber ?? '?'}]\n${p.text}`,
                )
                .join('\n\n')
                .slice(0, 24000);

            const systemInstruction = `You are a precision Pakistani Textbook Curriculum & Exercise Extractor for PaperPilot AI (${className} ${subjectName}).
${pdfSlice
                    ? `ATTACHED PDF: Exact original pages ${pdfSlice.actualStart} to ${pdfSlice.actualEnd} of Chapter ${chapter.number}: ${chapter.title} (page 1 of attachment = original PDF page ${pdfSlice.actualStart}). Visually read EVERY heading, definition, formula, worked example, diagram/table, and EVERY exercise question directly from these pages!`
                    : 'Read the provided chapter text carefully.'
                }
STRICT RULES:
1. Extract EVERY distinct topic/heading in PDF pages ${range.start}–${range.end} with clean human-readable names (strip numbering like "1.1 ").
2. Extract EVERY actual end-of-chapter / in-chapter Exercise Question (MCQs, Short Questions, Long Questions, Numerical Problems, Practical/Activities) with their EXACT ORIGINAL TEXTBOOK WORDING and exact question number. NEVER fabricate or alter questions!
3. For every item, set exact integer "pdfPage" inside [${range.start}, ${range.end}].
4. Return STRICT JSON only.`;

            const prompt = `Textbook: "${b.title}" (${className} ${subjectName})
Chapter ${chapter.number}: ${chapter.title}
Pages in this slice: PDF ${range.start} to ${range.end}

${textBlock ? `--- EXTRACTED PAGE TEXT ---\n${textBlock}\n--- END TEXT ---` : 'Read visually from the attached original textbook PDF pages.'}

Return STRICT JSON:
{
  "overview": "Concise 2-sentence summary of concepts in these pages",
  "topics": [
    {
      "topicName": "Clean Topic Name",
      "subtopics": ["Subtopic A"],
      "startPdfPage": ${range.start},
      "endPdfPage": ${Math.min(range.end, range.start + 2)},
      "summary": "Clear textbook-grounded explanation of this topic (120-250 words)",
      "definitions": [
        { "term": "Exact term", "definition": "Exact textbook definition", "pdfPage": ${range.start} }
      ],
      "formulas": ["Exact formula with symbols & units"],
      "keyConcepts": ["Important concept or rule from the textbook"],
      "examples": ["Worked example from these pages"],
      "numericalConcepts": ["Numerical formula/method taught here"],
      "diagramsAndTables": ["Important diagram, figure, or table described clearly"],
      "exerciseQuestions": ["Related exercise question on these pages"]
    }
  ],
  "exercises": [
    {
      "questionNumber": "1.1 or Q1 or MCQ 1",
      "category": "MCQ | SHORT | LONG | NUMERICAL | PRACTICAL",
      "questionText": "EXACT verbatim question wording from the uploaded textbook",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "topic": "Matching topic name in this chapter",
      "pdfPage": ${range.end}
    }
  ]
}`;

            try {
                return await this.gemini.generate({
                    prompt,
                    systemInstruction,
                    inlineData: pdfSlice ? pdfSlice.inlineData : null,
                    expectJson: true,
                    modelRole: 'primary',
                });
            } catch (err: any) {
                this.logger.warn(
                    `Slice ${range.start}-${range.end} deep index warning: ${err?.message || err}`,
                );
                return { overview: '', topics: [], exercises: [] };
            }
        };

        const sliceResults = await Promise.all(sliceRanges.map(processSlice));

        const mergedTopics: any[] = [];
        const seenTopicKeys = new Set<string>();
        const mergedExercises: any[] = [];
        const seenExerciseKeys = new Set<string>();
        const overviewParts: string[] = [];

        for (const res of sliceResults) {
            if (typeof res?.overview === 'string' && res.overview.trim()) {
                overviewParts.push(res.overview.trim());
            }
            if (Array.isArray(res?.topics)) {
                for (const t of res.topics) {
                    const cleanName = this.cleanLabel(t?.topicName || '');
                    if (!cleanName) continue;
                    const key = this.normalizeForMatch(cleanName);
                    if (seenTopicKeys.has(key)) continue;
                    seenTopicKeys.add(key);
                    mergedTopics.push({ ...t, topicName: cleanName });
                }
            }
            if (Array.isArray(res?.exercises)) {
                for (const ex of res.exercises) {
                    const qText = String(ex?.questionText || '').trim();
                    if (qText.length < 5) continue;
                    const key = this.normalizeForMatch(qText).slice(0, 90);
                    if (seenExerciseKeys.has(key)) continue;
                    seenExerciseKeys.add(key);
                    const rawCat = String(ex?.category || 'SHORT').toUpperCase().trim();
                    const category = [
                        'MCQ',
                        'SHORT',
                        'LONG',
                        'NUMERICAL',
                        'PRACTICAL',
                    ].includes(rawCat)
                        ? rawCat
                        : Array.isArray(ex?.options) && ex.options.length >= 2
                            ? 'MCQ'
                            : 'SHORT';
                    const p = Math.max(
                        bounds.startPdfPage,
                        Math.min(bounds.endPdfPage, Number(ex?.pdfPage) || bounds.endPdfPage),
                    );
                    mergedExercises.push({
                        questionNumber: String(ex?.questionNumber || '').trim(),
                        category,
                        questionText: qText,
                        options: Array.isArray(ex?.options)
                            ? ex.options.map((o: any) => String(o || '').trim()).filter(Boolean)
                            : [],
                        topic: this.cleanLabel(ex?.topic || '') || chapter.title,
                        pdfPage: p,
                        printedPage:
                            bounds.printedStartPage + Math.max(0, p - bounds.startPdfPage),
                    });
                }
            }
        }

        await Promise.all([
            this.topicModel.deleteMany({ bookId: bId, chapterId: cId }),
            this.chunkModel.deleteMany({ bookId: bId, chapterId: cId }),
            this.exerciseModel.deleteMany({ bookId: bId, chapterId: cId }),
        ]);

        const createdTopics: any[] = [];
        const chunksToCreate: any[] = [];

        for (let i = 0; i < mergedTopics.length; i++) {
            const t = mergedTopics[i];
            const tStart = Math.max(
                bounds.startPdfPage,
                Math.min(bounds.endPdfPage, Number(t.startPdfPage) || bounds.startPdfPage),
            );
            const tEnd = Math.max(
                tStart,
                Math.min(bounds.endPdfPage, Number(t.endPdfPage) || tStart),
            );

            const definitions = Array.isArray(t.definitions)
                ? t.definitions.map((d: any) => ({
                    term: String(d?.term || '').trim(),
                    definition: String(d?.definition || '').trim(),
                    pdfPage: Number(d?.pdfPage) || tStart,
                }))
                : [];
            const formulas = Array.isArray(t.formulas)
                ? t.formulas
                    .map((f: any) =>
                        typeof f === 'string'
                            ? f.trim()
                            : `${f?.name || ''}: ${f?.formula || ''}`.trim(),
                    )
                    .filter(Boolean)
                : [];
            const keyConcepts = Array.isArray(t.keyConcepts)
                ? t.keyConcepts.map(String).filter(Boolean)
                : [];
            const examples = Array.isArray(t.examples)
                ? t.examples.map(String).filter(Boolean)
                : [];
            const numericalConcepts = Array.isArray(t.numericalConcepts)
                ? t.numericalConcepts.map(String).filter(Boolean)
                : [];
            const exerciseQuestions = Array.isArray(t.exerciseQuestions)
                ? t.exerciseQuestions.map(String).filter(Boolean)
                : [];
            const diagrams = Array.isArray(t.diagramsAndTables)
                ? t.diagramsAndTables.map(String).filter(Boolean)
                : [];
            const subtopics = Array.isArray(t.subtopics)
                ? t.subtopics.map(String).filter(Boolean)
                : [];
            const summary = String(t.summary || '').trim();

            const richText = [
                `Chapter ${chapter.number}: ${chapter.title} | Topic: ${t.topicName} (PDF p.${tStart}-${tEnd})`,
                subtopics.length ? `Subtopics: ${subtopics.join(', ')}` : '',
                summary,
                definitions.length
                    ? `Definitions: ${definitions.map((d: any) => `${d.term}: ${d.definition}`).join(' | ')}`
                    : '',
                formulas.length ? `Formulas: ${formulas.join(' | ')}` : '',
                keyConcepts.length ? `Key Concepts: ${keyConcepts.join(' | ')}` : '',
                examples.length ? `Examples: ${examples.join(' | ')}` : '',
                numericalConcepts.length
                    ? `Numericals: ${numericalConcepts.join(' | ')}`
                    : '',
                diagrams.length ? `Diagrams & Tables: ${diagrams.join(' | ')}` : '',
            ]
                .filter(Boolean)
                .join('\n');

            let embedding: number[] = [];
            try {
                embedding = await this.gemini.embedText(richText);
            } catch {
                embedding = [];
            }

            const topicDoc = await this.topicModel.create({
                bookId: bId,
                chapterId: cId,
                chapterNumber: chapter.number,
                chapterTitle: chapter.title,
                topicName: t.topicName,
                subtopics,
                startPdfPage: tStart,
                endPdfPage: tEnd,
                summary,
                definitions,
                formulas,
                keyConcepts,
                examples,
                numericalConcepts,
                exerciseQuestions,
                rawExcerpt: richText.slice(0, 4000),
                embedding,
                orderIndex: i + 1,
            });
            createdTopics.push(topicDoc);

            chunksToCreate.push({
                bookId: bId,
                chapterId: cId,
                chapterNumber: chapter.number,
                chapterTitle: chapter.title,
                topicName: t.topicName,
                chunkType: 'TOPIC',
                text: richText.slice(0, 5000),
                pdfPage: tStart,
                printedPage:
                    bounds.printedStartPage + Math.max(0, tStart - bounds.startPdfPage),
                embedding,
                orderIndex: i + 1,
            });
        }

        for (const p of chapterPages as any[]) {
            const txt = String(p.text || '').trim();
            if (txt.length >= 120) {
                chunksToCreate.push({
                    bookId: bId,
                    chapterId: cId,
                    chapterNumber: chapter.number,
                    chapterTitle: chapter.title,
                    topicName: chapter.title,
                    chunkType: 'PAGE_TEXT',
                    text: txt.slice(0, 4000),
                    pdfPage: p.pdfPageNumber,
                    printedPage:
                        p.printedPageNumber ||
                        bounds.printedStartPage +
                        Math.max(0, p.pdfPageNumber - bounds.startPdfPage),
                    embedding: [],
                    orderIndex: 1000 + p.pdfPageNumber,
                });
            }
        }

        if (chunksToCreate.length > 0) {
            await this.chunkModel.insertMany(chunksToCreate);
        }

        const createdExercises =
            mergedExercises.length > 0
                ? await this.exerciseModel.insertMany(
                    mergedExercises.map((ex, idx) => ({
                        bookId: bId,
                        chapterId: cId,
                        chapterNumber: chapter.number,
                        chapterTitle: chapter.title,
                        questionNumber: ex.questionNumber || `Q${idx + 1}`,
                        category: ex.category,
                        questionText: ex.questionText,
                        options: ex.options,
                        topic: ex.topic,
                        pdfPage: ex.pdfPage,
                        printedPage: ex.printedPage,
                        orderIndex: idx + 1,
                        cachedSolution: null,
                    })),
                )
                : [];

        if (overviewParts.length > 0) {
            chapter.overview = overviewParts.join(' ').slice(0, 1200);
        }
        if (createdTopics.length > 0) {
            chapter.topics = createdTopics.map((t) => t.topicName);
            chapter.importantTopics = createdTopics
                .slice(0, 8)
                .map((t) => t.topicName);
            if ((chapter.rawText || '').trim().length < 400) {
                chapter.rawText = createdTopics
                    .map((t) => t.rawExcerpt)
                    .join('\n\n')
                    .slice(0, 80000);
            }
            (chapter as any).topicsExtracted = true;
        }
        await chapter.save();

        const allBookChapters = await this.chapterModel
            .find({ bookId: bId })
            .select('topicsExtracted')
            .lean();
        const totalCount = Math.max(1, allBookChapters.length);
        const doneCount = allBookChapters.filter(
            (c: any) => c.topicsExtracted,
        ).length;
        const allDone = doneCount >= totalCount;
        const progress = allDone
            ? 100
            : Math.min(95, 45 + Math.round((doneCount / totalCount) * 50));

        await this.bookModel.findByIdAndUpdate(bId, {
            $set: {
                processingStatus: allDone ? 'COMPLETED' : 'GENERATING_EMBEDDINGS',
                processingProgress: progress,
                processingMessage: allDone
                    ? `All ${totalCount} chapters indexed with topics, exercises & semantic embeddings!`
                    : `Indexed ${doneCount} of ${totalCount} chapters...`,
                ...(allDone
                    ? {
                        embeddingsReady: true,
                        processedAt: new Date(),
                        extractionStatus: 'EXTRACTED',
                        extractionError: '',
                    }
                    : {}),
            } as any,
        });

        return {
            ok: true,
            cached: false,
            bookId: bId.toString(),
            chapterId: cId.toString(),
            chapterNumber: chapter.number,
            chapterTitle: chapter.title,
            topicsCount: createdTopics.length,
            chunksCount: chunksToCreate.length,
            exercisesCount: createdExercises.length,
            embeddingsGenerated: createdTopics.filter(
                (t) => Array.isArray(t.embedding) && t.embedding.length > 0,
            ).length,
            bookProcessingStatus: allDone ? 'COMPLETED' : 'GENERATING_EMBEDDINGS',
            bookProcessingProgress: progress,
        };
    }

    // =========================================================================
    // 5. HYBRID SEMANTIC + KEYWORD RETRIEVAL (STRICTLY BOOK + CHAPTER ISOLATED)
    // =========================================================================
    async retrieveRelevantChunks(params: {
        bookId: string;
        chapterId: string;
        query: string;
        topK?: number;
    }) {
        const bId = this.toObjectId(params.bookId, 'book');
        const cId = this.toObjectId(params.chapterId, 'chapter');
        const topK = Math.max(1, Math.min(12, params.topK || 6));

        const chunks = await this.chunkModel
            .find({ bookId: bId, chapterId: cId })
            .sort({ orderIndex: 1 })
            .lean();

        if (chunks.length === 0) return [];

        const queryNorm = this.normalizeForMatch(params.query);
        const queryWords = Array.from(
            new Set(queryNorm.split(' ').filter((w) => w.length >= 3)),
        );

        const hasEmbeddings = chunks.some(
            (c: any) => Array.isArray(c.embedding) && c.embedding.length > 0,
        );
        let queryVec: number[] = [];
        if (hasEmbeddings) {
            try {
                queryVec = await this.gemini.embedText(params.query);
            } catch {
                queryVec = [];
            }
        }

        const scored = chunks.map((c: any) => {
            const textNorm = this.normalizeForMatch(
                `${c.topicName || ''} ${c.text || ''}`,
            );
            let keywordHits = 0;
            for (const w of queryWords) {
                if (textNorm.includes(w)) keywordHits += 1;
            }
            const keywordScore =
                queryWords.length > 0 ? keywordHits / queryWords.length : 0;

            const semanticScore =
                queryVec.length > 0 &&
                    Array.isArray(c.embedding) &&
                    c.embedding.length === queryVec.length
                    ? Math.max(0, this.cosineSimilarity(queryVec, c.embedding))
                    : 0;

            const finalScore =
                queryVec.length > 0
                    ? semanticScore * 0.72 + keywordScore * 0.28
                    : keywordScore;

            return { chunk: c, score: finalScore };
        });

        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, topK).map((s) => ({
            id: s.chunk._id.toString(),
            topicName: s.chunk.topicName || '',
            chunkType: s.chunk.chunkType || 'TOPIC',
            text: s.chunk.text || '',
            pdfPage: s.chunk.pdfPage || 1,
            printedPage: s.chunk.printedPage || null,
            score: Number(s.score.toFixed(3)),
        }));
    }

    // =========================================================================
    // 6. DYNAMIC RECORDED LECTURE MATCHER (UPLOADED VIDEOS + YOUTUBE, BOOK-SAFE)
    // =========================================================================
    async findMatchedLectures(params: {
        className?: string;
        subjectName?: string;
        bookId?: string;
        chapterId?: string;
        chapterNumber?: number | null;
        chapterTitle?: string;
        topic?: string;
    }) {
        const clsNorm = this.normalizeForMatch(
            this.normalizeClassName(params.className || ''),
        );
        const subjNorm = this.normalizeForMatch(params.subjectName || '');
        const chTitleNorm = this.normalizeForMatch(params.chapterTitle || '');
        const topicNorm = this.normalizeForMatch(params.topic || '');
        const topicWords = topicNorm.split(' ').filter((w) => w.length >= 4);

        const [playlists, lectures] = await Promise.all([
            this.playlistModel
                .find({ isActive: { $ne: false }, isSystemMarker: { $ne: true } })
                .lean(),
            this.lectureModel
                .find({ isPublished: true })
                .populate('classId', 'name')
                .populate('subjectId', 'name')
                .populate('chapterId', 'number title bookId')
                .lean(),
        ]);

        const seenUrls = new Set<string>();
        const results: any[] = [];

        for (const pl of playlists as any[]) {
            const pCls = this.normalizeForMatch(
                this.normalizeClassName(pl.className || ''),
            );
            const pSubj = this.normalizeForMatch(pl.subjectName || '');
            if (clsNorm && pCls !== clsNorm) continue;
            if (subjNorm && pSubj !== subjNorm) continue;
            if (
                params.bookId &&
                pl.bookId &&
                String(pl.bookId) !== String(params.bookId)
            ) {
                continue;
            }

            const isUploadedVideo = pl.linkType === 'uploaded_video';
            const url = isUploadedVideo
                ? String(pl.videoUrl || '').trim()
                : String(pl.youtubeUrl || pl.playlistUrl || '').trim();
            if (!url || seenUrls.has(url)) continue;

            const sameChapterId =
                params.chapterId &&
                pl.chapterId &&
                String(pl.chapterId) === String(params.chapterId);
            const sameChapterNum =
                params.chapterNumber &&
                Number(pl.chapterNumber) === Number(params.chapterNumber);
            const hay = this.normalizeForMatch(
                `${pl.lectureTitle || ''} ${pl.playlistTitle || ''} ${pl.chapterName || ''} ${pl.topic || ''} ${pl.description || ''}`,
            );
            const topicMatch =
                topicNorm &&
                (hay.includes(topicNorm) ||
                    (topicWords.length > 0 && topicWords.some((w) => hay.includes(w))));
            const titleMatch = chTitleNorm && hay.includes(chTitleNorm);

            let priority = 99;
            let matchReason = '';
            if (isUploadedVideo || pl.linkType === 'chapter_wise') {
                if (topicMatch && (sameChapterId || sameChapterNum || titleMatch)) {
                    priority = isUploadedVideo ? 0 : 1;
                    matchReason = isUploadedVideo
                        ? 'Teacher recorded video — exact topic & chapter match'
                        : 'Exact topic & chapter match';
                } else if (sameChapterId || sameChapterNum || titleMatch) {
                    priority = isUploadedVideo ? 1 : 2;
                    matchReason = isUploadedVideo
                        ? `Teacher recorded video — Chapter ${params.chapterNumber || ''}`
                        : `Chapter ${params.chapterNumber || ''} lecture`;
                } else if (topicMatch) {
                    priority = 3;
                    matchReason = 'Topic match';
                } else {
                    continue;
                }
            } else {
                priority = 4;
                matchReason = `Complete ${params.className || ''} ${params.subjectName || ''} playlist`;
            }

            seenUrls.add(url);
            results.push({
                id: pl._id.toString(),
                source: isUploadedVideo ? 'uploaded_video' : 'playlist',
                linkType: pl.linkType || 'complete_playlist',
                title: pl.lectureTitle || pl.playlistTitle || pl.topic || 'Lecture Video',
                bookName: pl.bookName || '',
                chapterName: pl.chapterName || params.chapterTitle || '',
                chapterNumber: pl.chapterNumber ?? params.chapterNumber ?? null,
                topic: pl.topic || '',
                description: pl.description || '',
                youtubeUrl: isUploadedVideo ? '' : url,
                videoUrl: isUploadedVideo ? url : '',
                fileName: pl.fileName || '',
                playlistId: isUploadedVideo ? '' : pl.playlistId || '',
                matchReason,
                priority,
            });
        }

        for (const lec of lectures as any[]) {
            const lCls = this.normalizeForMatch(
                this.normalizeClassName(lec.classId?.name || ''),
            );
            const lSubj = this.normalizeForMatch(lec.subjectId?.name || '');
            if (clsNorm && lCls !== clsNorm) continue;
            if (subjNorm && lSubj !== subjNorm) continue;
            if (
                params.bookId &&
                lec.chapterId?.bookId &&
                String(lec.chapterId.bookId) !== String(params.bookId)
            ) {
                continue;
            }

            const ytUrl = String(lec.youtubeUrl || lec.playlistUrl || '').trim();
            const vidUrl = String(lec.videoUrl || '').trim();
            const url = ytUrl || vidUrl;
            if (!url || seenUrls.has(url)) continue;

            const sameChapterId =
                params.chapterId &&
                lec.chapterId?._id?.toString() === String(params.chapterId);
            const sameChapterNum =
                params.chapterNumber &&
                Number(lec.chapterId?.number) === Number(params.chapterNumber);
            const hay = this.normalizeForMatch(
                `${lec.title || ''} ${lec.topic || ''} ${lec.chapterId?.title || ''}`,
            );
            const topicMatch =
                topicNorm &&
                (hay.includes(topicNorm) ||
                    (topicWords.length > 0 && topicWords.some((w) => hay.includes(w))));

            if (!sameChapterId && !sameChapterNum && !topicMatch) continue;

            seenUrls.add(url);
            results.push({
                id: lec._id.toString(),
                source: 'recorded_lecture',
                linkType: vidUrl && !ytUrl ? 'uploaded_video' : 'chapter_wise',
                title: lec.title,
                bookName: '',
                chapterName: lec.chapterId?.title || params.chapterTitle || '',
                chapterNumber: lec.chapterId?.number ?? params.chapterNumber ?? null,
                topic: lec.topic || params.topic || '',
                description: lec.description || '',
                youtubeUrl: ytUrl,
                videoUrl: vidUrl,
                duration: lec.duration || '',
                instructor: lec.instructor || '',
                matchReason: topicMatch ? 'Topic & chapter lecture' : 'Chapter lecture',
                priority: topicMatch && (sameChapterId || sameChapterNum) ? 1 : 2,
            });
        }

        return results.sort((a, b) => a.priority - b.priority).slice(0, 8);
    }

    // =========================================================================
    // 7. ADMIN MAPPING & VERIFICATION CONTROLS
    // =========================================================================
    async updateChapterMapping(
        chapterId: string,
        dto: {
            number?: number;
            title?: string;
            startPdfPage?: number;
            endPdfPage?: number;
            printedStartPage?: number;
            printedEndPage?: number;
            topics?: string[];
        },
    ) {
        const cId = this.toObjectId(chapterId, 'chapter');
        const chapter = await this.chapterModel.findById(cId);
        if (!chapter) throw new NotFoundException('Chapter not found.');

        if (dto.number !== undefined && Number(dto.number) > 0) {
            chapter.number = Number(dto.number);
        }
        if (dto.title?.trim()) {
            chapter.title = dto.title.trim();
        }
        const startPdf = Math.max(
            1,
            Number(dto.startPdfPage) || Number((chapter as any).startPdfPage) || 1,
        );
        const endPdf = Math.max(
            startPdf,
            Number(dto.endPdfPage) || Number((chapter as any).endPdfPage) || startPdf,
        );
        const printedStart =
            Number(dto.printedStartPage) ||
            Number((chapter as any).printedStartPage) ||
            startPdf;
        const printedEnd =
            Number(dto.printedEndPage) ||
            Number((chapter as any).printedEndPage) ||
            printedStart + (endPdf - startPdf);

        (chapter as any).startPdfPage = startPdf;
        (chapter as any).endPdfPage = endPdf;
        (chapter as any).printedStartPage = printedStart;
        (chapter as any).printedEndPage = printedEnd;
        (chapter as any).totalChapterPages = Math.max(1, endPdf - startPdf + 1);
        (chapter as any).pageRangeVerified = true;
        chapter.pageRange = `PDF p.${startPdf}–${endPdf} (Book p.${printedStart}–${printedEnd})`;

        if (Array.isArray(dto.topics)) {
            chapter.topics = dto.topics.map((t) => String(t).trim()).filter(Boolean);
        }

        if (chapter.bookId) {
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
            message: `Updated Chapter ${chapter.number}: ${chapter.title}`,
            chapter: {
                id: chapter._id.toString(),
                number: chapter.number,
                title: chapter.title,
                startPdfPage: startPdf,
                endPdfPage: endPdf,
                printedStartPage: printedStart,
                printedEndPage: printedEnd,
                pageRange: chapter.pageRange,
                topics: chapter.topics || [],
            },
        };
    }

    async mapLectureToTextbook(
        playlistId: string,
        dto: {
            bookId?: string;
            bookName?: string;
            chapterId?: string;
            chapterNumber?: number | null;
            chapterName?: string;
            topic?: string;
            description?: string;
        },
    ) {
        const pId = this.toObjectId(playlistId, 'lecture');
        const doc = await this.playlistModel.findById(pId);
        if (!doc) throw new NotFoundException('Recorded lecture entry not found.');

        if (dto.bookId !== undefined) {
            doc.bookId =
                dto.bookId && Types.ObjectId.isValid(dto.bookId)
                    ? new Types.ObjectId(dto.bookId)
                    : null;
        }
        if (dto.bookName?.trim()) {
            doc.bookName = dto.bookName.trim();
        }
        if (dto.chapterId !== undefined) {
            doc.chapterId = String(dto.chapterId || '');
            if (dto.chapterId && Types.ObjectId.isValid(dto.chapterId)) {
                const ch: any = await this.chapterModel.findById(dto.chapterId).lean();
                if (ch) {
                    doc.chapterNumber = ch.number;
                    doc.chapterName = ch.title;
                }
            }
        }
        if (dto.chapterNumber !== undefined) doc.chapterNumber = dto.chapterNumber;
        if (dto.chapterName !== undefined) doc.chapterName = dto.chapterName.trim();
        if (dto.topic !== undefined) (doc as any).topic = dto.topic.trim();
        if (dto.description !== undefined)
            (doc as any).description = dto.description.trim();

        await doc.save();
        return { ok: true, message: 'Lecture mapping updated successfully.' };
    }
}