import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  SubjectPlaylist,
  SubjectPlaylistDocument,
} from './playlist.schema';
import {
  Book,
  BookDocument,
  Chapter,
  ChapterDocument,
  ClassLevel,
  ClassLevelDocument,
  Subject,
  SubjectDocument,
} from '../schemas/schemas';

const ALLOWED_CLASSES = ['Class 9', 'Class 10', 'Class 11', 'Class 12'];

@Injectable()
export class PlaylistsService {
  constructor(
    @InjectModel(SubjectPlaylist.name)
    private playlistModel: Model<SubjectPlaylistDocument>,
    @InjectModel(ClassLevel.name)
    private classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name)
    private subjectModel: Model<SubjectDocument>,
    @InjectModel(Book.name)
    private bookModel: Model<BookDocument>,
    @InjectModel(Chapter.name)
    private chapterModel: Model<ChapterDocument>,
  ) { }

  private normalizeClassName(name: string): string {
    const clean = String(name || '').trim();
    const match = clean.match(/(\d+)/);
    if (match && ['9', '10', '11', '12'].includes(match[1])) {
      return `Class ${match[1]}`;
    }
    return clean;
  }

  private extractYouTubeMeta(
    rawUrl: string,
    linkType: 'complete_playlist' | 'chapter_wise',
  ): { url: string; mediaId: string } {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) {
      throw new BadRequestException('YouTube URL is required.');
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException('Please enter a valid YouTube URL.');
    }

    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    const isYouTube =
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'youtu.be' ||
      host === 'music.youtube.com';

    if (!isYouTube) {
      throw new BadRequestException(
        'Only valid YouTube links (youtube.com or youtu.be) are allowed.',
      );
    }

    const listId = parsed.searchParams.get('list') || '';
    const videoId =
      parsed.searchParams.get('v') ||
      (host === 'youtu.be'
        ? parsed.pathname.replace(/^\//, '').split('/')[0]
        : '') ||
      (parsed.pathname.startsWith('/shorts/')
        ? parsed.pathname.split('/')[2] || ''
        : '') ||
      (parsed.pathname.startsWith('/live/')
        ? parsed.pathname.split('/')[2] || ''
        : '') ||
      (parsed.pathname.startsWith('/embed/')
        ? parsed.pathname.split('/')[2] || ''
        : '');

    if (linkType === 'complete_playlist') {
      if (!listId) {
        throw new BadRequestException(
          'Complete Subject Playlist must be a valid YouTube playlist URL containing list=...',
        );
      }
      return { url: trimmed, mediaId: listId };
    }

    if (!videoId && !listId) {
      throw new BadRequestException(
        'Please provide a valid YouTube video URL or YouTube playlist URL.',
      );
    }

    return { url: trimmed, mediaId: videoId || listId };
  }

  private buildUniqueKey(params: {
    linkType: 'complete_playlist' | 'chapter_wise';
    className: string;
    subjectName: string;
    bookName: string;
    chapterName?: string;
    youtubeUrl?: string;
  }): string {
    const norm = (s: string) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');

    if (params.linkType === 'chapter_wise') {
      return `chapter_wise::${norm(params.className)}::${norm(params.subjectName)}::${norm(params.chapterName || '')}::${norm(params.youtubeUrl || '')}`;
    }

    return `${norm(params.className)}::${norm(params.subjectName)}::${norm(params.bookName)}`;
  }

  private serializeItem(doc: any): any {
    const linkType =
      doc.linkType === 'chapter_wise' ? 'chapter_wise' : 'complete_playlist';
    const youtubeUrl = doc.youtubeUrl || doc.playlistUrl || '';
    const lectureTitle = doc.lectureTitle || doc.playlistTitle || '';

    return {
      id: doc._id.toString(),
      className: this.normalizeClassName(doc.className),
      subjectName: doc.subjectName || '',
      bookId: doc.bookId ? doc.bookId.toString() : '',
      bookName: doc.bookName || `${doc.className} ${doc.subjectName} Textbook`,
      linkType,
      chapterId: doc.chapterId || '',
      chapterNumber:
        typeof doc.chapterNumber === 'number' ? doc.chapterNumber : null,
      chapterName: doc.chapterName || '',
      topic: doc.topic || '',
      lectureTitle,
      playlistTitle: lectureTitle,
      youtubeUrl,
      playlistUrl: youtubeUrl,
      playlistId: doc.playlistId || '',
      isActive: doc.isActive !== false,
      createdAt: doc.createdAt || null,
      updatedAt: doc.updatedAt || null,
    };
  }

  private async buildAcademicTree(): Promise<any[]> {
    const [classes, subjects, books, chapters] = await Promise.all([
      this.classModel.find({ isActive: true }).sort({ order: 1 }).lean(),
      this.subjectModel.find({ isActive: true }).sort({ name: 1 }).lean(),
      this.bookModel.find().sort({ createdAt: -1 }).lean(),
      this.chapterModel.find().sort({ number: 1, startPdfPage: 1 }).lean(),
    ]);

    const filteredClasses = classes
      .filter((c: any) =>
        ALLOWED_CLASSES.includes(this.normalizeClassName(c.name)),
      )
      .sort(
        (a: any, b: any) =>
          ALLOWED_CLASSES.indexOf(this.normalizeClassName(a.name)) -
          ALLOWED_CLASSES.indexOf(this.normalizeClassName(b.name)),
      );

    return filteredClasses.map((cls: any) => {
      const clsId = cls._id.toString();
      const clsName = this.normalizeClassName(cls.name);

      const clsSubjects = subjects
        .filter((s: any) => s.classId?.toString() === clsId)
        .map((sub: any) => {
          const subId = sub._id.toString();

          const subBooks = books
            .filter(
              (b: any) =>
                b.classId?.toString() === clsId &&
                b.subjectId?.toString() === subId,
            )
            .map((b: any) => {
              const bIdStr = b._id.toString();
              const bookChapters = chapters
                .filter((ch: any) => ch.bookId?.toString() === bIdStr)
                .sort((a: any, b2: any) => (a.number || 0) - (b2.number || 0))
                .map((ch: any) => ({
                  id: ch._id.toString(),
                  number: ch.number,
                  title: ch.title,
                  bookId: bIdStr,
                  topics: ch.topics || [],
                }));
              return {
                id: bIdStr,
                title: b.title,
                pdfUrl: b.pdfUrl || '',
                chapters: bookChapters,
              };
            });

          const fallbackBook = {
            id: '',
            title: `${clsName} ${sub.name} Textbook (Standard)`,
            pdfUrl: sub.bookPdfUrl || '',
            chapters: [],
          };

          const resolvedBooks = subBooks.length > 0 ? subBooks : [fallbackBook];

          // Prefer strictly book-scoped synced chapters when uploaded books exist!
          const bookScopedChapters = subBooks.flatMap((b) => b.chapters || []);
          const fallbackSubjectChapters = chapters
            .filter((ch: any) => ch.subjectId?.toString() === subId)
            .sort((a: any, b: any) => (a.number || 0) - (b.number || 0))
            .map((ch: any) => ({
              id: ch._id.toString(),
              number: ch.number,
              title: ch.title,
              bookId: ch.bookId ? ch.bookId.toString() : '',
              topics: ch.topics || [],
            }));

          return {
            id: subId,
            name: sub.name,
            books: resolvedBooks,
            chapters:
              bookScopedChapters.length > 0
                ? bookScopedChapters
                : fallbackSubjectChapters,
          };
        });

      return {
        id: clsId,
        name: clsName,
        subtitle: cls.subtitle || '',
        subjects: clsSubjects,
      };
    });
  }

  async getMeta(): Promise<any> {
    const classes = await this.buildAcademicTree();
    return { classes };
  }

  async getAdminPlaylists(): Promise<any> {
    const [classes, docs] = await Promise.all([
      this.buildAcademicTree(),
      this.playlistModel
        .find({ isSystemMarker: { $ne: true } })
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    const items = docs.map((d: any) => this.serializeItem(d));

    return {
      classes,
      playlists: items,
      items,
    };
  }

  async createPlaylist(body: any): Promise<any> {
    const className = this.normalizeClassName(body?.className || body?.class);
    const subjectName = String(body?.subjectName || body?.subject || '').trim();
    const bookName =
      String(body?.bookName || '').trim() ||
      `${className} ${subjectName} Textbook (Standard)`;
    const linkType: 'complete_playlist' | 'chapter_wise' =
      body?.linkType === 'chapter_wise' ? 'chapter_wise' : 'complete_playlist';

    if (!ALLOWED_CLASSES.includes(className)) {
      throw new BadRequestException(
        'Please select Class 9, Class 10, Class 11, or Class 12.',
      );
    }
    if (!subjectName) {
      throw new BadRequestException('Subject is required.');
    }

    const { url: youtubeUrl, mediaId } = this.extractYouTubeMeta(
      body?.youtubeUrl || body?.playlistUrl,
      linkType,
    );

    let chapterId = '';
    let chapterNumber: any = null;
    let chapterName = '';
    const topic = String(body?.topic || '').trim();

    if (linkType === 'chapter_wise') {
      chapterId = String(body?.chapterId || '').trim();
      chapterNumber =
        body?.chapterNumber !== undefined &&
          body?.chapterNumber !== null &&
          body?.chapterNumber !== ''
          ? Number(body.chapterNumber)
          : null;
      chapterName = String(body?.chapterName || '').trim();

      if (chapterId && Types.ObjectId.isValid(chapterId)) {
        const chDoc: any = await this.chapterModel.findById(chapterId).lean();
        if (chDoc) {
          chapterNumber = chDoc.number;
          chapterName = chDoc.title;
        }
      }

      if (!chapterName) {
        throw new BadRequestException(
          'Please select a chapter for Chapter-Wise Lecture.',
        );
      }
    }

    const rawTitle = String(
      body?.lectureTitle || body?.playlistTitle || body?.title || '',
    ).trim();
    const finalTitle =
      rawTitle ||
      (linkType === 'complete_playlist'
        ? `${className} ${subjectName} Complete Playlist`
        : `${chapterName} — Lecture`);

    const uniqueKey = this.buildUniqueKey({
      linkType,
      className,
      subjectName,
      bookName,
      chapterName,
      youtubeUrl,
    });

    const existing = await this.playlistModel.findOne({ uniqueKey }).lean();
    if (existing) {
      throw new ConflictException(
        linkType === 'complete_playlist'
          ? `A Complete Subject Playlist already exists for ${className} ${subjectName} (${bookName}). Edit it instead.`
          : 'This exact YouTube link is already added to this chapter.',
      );
    }

    const bookObjectId =
      body?.bookId && Types.ObjectId.isValid(String(body.bookId))
        ? new Types.ObjectId(String(body.bookId))
        : null;

    const created = await this.playlistModel.create({
      className,
      subjectName,
      bookId: bookObjectId,
      bookName,
      linkType,
      chapterId,
      chapterNumber,
      chapterName,
      topic,
      lectureTitle: finalTitle,
      playlistTitle: finalTitle,
      youtubeUrl,
      playlistUrl: youtubeUrl,
      playlistId: mediaId,
      uniqueKey,
      isActive: true,
      isSystemMarker: false,
    });

    const serialized = this.serializeItem(created.toObject());
    return {
      ok: true,
      message:
        linkType === 'complete_playlist'
          ? 'Complete Subject Playlist saved successfully!'
          : 'Chapter-Wise Lecture saved successfully!',
      playlist: serialized,
    };
  }

  async updatePlaylist(id: string, body: any): Promise<any> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid ID.');
    }

    const doc = await this.playlistModel.findById(id);
    if (!doc || doc.isSystemMarker) {
      throw new NotFoundException('Recorded lecture entry not found.');
    }

    const className = body?.className
      ? this.normalizeClassName(body.className)
      : doc.className;
    const subjectName =
      body?.subjectName !== undefined
        ? String(body.subjectName).trim()
        : doc.subjectName;
    const bookName =
      body?.bookName !== undefined
        ? String(body.bookName).trim() || doc.bookName
        : doc.bookName;

    const linkType: 'complete_playlist' | 'chapter_wise' =
      body?.linkType === 'chapter_wise'
        ? 'chapter_wise'
        : body?.linkType === 'complete_playlist'
          ? 'complete_playlist'
          : doc.linkType === 'chapter_wise'
            ? 'chapter_wise'
            : 'complete_playlist';

    const { url: youtubeUrl, mediaId } = this.extractYouTubeMeta(
      body?.youtubeUrl ?? body?.playlistUrl ?? doc.youtubeUrl ?? doc.playlistUrl,
      linkType,
    );

    let chapterId = '';
    let chapterNumber: any = null;
    let chapterName = '';

    if (linkType === 'chapter_wise') {
      chapterId =
        body?.chapterId !== undefined
          ? String(body.chapterId || '').trim()
          : doc.chapterId || '';
      chapterNumber =
        body?.chapterNumber !== undefined && body?.chapterNumber !== ''
          ? Number(body.chapterNumber)
          : doc.chapterNumber;
      chapterName =
        body?.chapterName !== undefined
          ? String(body.chapterName || '').trim()
          : doc.chapterName || '';

      if (chapterId && Types.ObjectId.isValid(chapterId)) {
        const chDoc: any = await this.chapterModel.findById(chapterId).lean();
        if (chDoc) {
          chapterNumber = chDoc.number;
          chapterName = chDoc.title;
        }
      }

      if (!chapterName) {
        throw new BadRequestException(
          'Please select a chapter for Chapter-Wise Lecture.',
        );
      }
    }

    const rawTitle = String(
      body?.lectureTitle ??
      body?.playlistTitle ??
      body?.title ??
      doc.lectureTitle ??
      doc.playlistTitle ??
      '',
    ).trim();
    const finalTitle =
      rawTitle ||
      (linkType === 'complete_playlist'
        ? `${className} ${subjectName} Complete Playlist`
        : `${chapterName} — Lecture`);

    const uniqueKey = this.buildUniqueKey({
      linkType,
      className,
      subjectName,
      bookName,
      chapterName,
      youtubeUrl,
    });

    const duplicate = await this.playlistModel
      .findOne({ uniqueKey, _id: { $ne: doc._id } })
      .lean();
    if (duplicate) {
      throw new ConflictException(
        'Another entry with this exact link/playlist already exists.',
      );
    }

    doc.className = className;
    doc.subjectName = subjectName;
    if (body?.bookId !== undefined) {
      doc.bookId =
        body.bookId && Types.ObjectId.isValid(String(body.bookId))
          ? new Types.ObjectId(String(body.bookId))
          : null;
    }
    doc.bookName = bookName;
    doc.linkType = linkType;
    doc.chapterId = chapterId;
    doc.chapterNumber = chapterNumber;
    doc.chapterName = chapterName;
    if (body?.topic !== undefined) {
      doc.topic = String(body.topic || '').trim();
    }
    doc.lectureTitle = finalTitle;
    doc.playlistTitle = finalTitle;
    doc.youtubeUrl = youtubeUrl;
    doc.playlistUrl = youtubeUrl;
    doc.playlistId = mediaId;
    doc.uniqueKey = uniqueKey;

    await doc.save();

    return {
      ok: true,
      message: 'Updated successfully!',
      playlist: this.serializeItem(doc.toObject()),
    };
  }

  async deletePlaylist(id: string): Promise<any> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid ID.');
    }

    const deleted = await this.playlistModel.findOneAndDelete({
      _id: id,
      isSystemMarker: { $ne: true },
    });
    if (!deleted) {
      throw new NotFoundException('Recorded lecture entry not found.');
    }

    return { ok: true, message: 'Deleted successfully.' };
  }

  async getStudentPlaylists(
    _userId?: string,
    className?: string,
    subjectName?: string,
  ): Promise<any> {
    const query: any = {
      isActive: { $ne: false },
      isSystemMarker: { $ne: true },
    };

    if (className) {
      query.className = this.normalizeClassName(className);
    }
    if (subjectName) {
      query.subjectName = String(subjectName).trim();
    }

    const [classes, docs] = await Promise.all([
      this.buildAcademicTree(),
      this.playlistModel
        .find(query)
        .sort({ chapterNumber: 1, createdAt: 1 })
        .lean(),
    ]);

    const items = docs.map((d: any) => this.serializeItem(d));
    const completePlaylists = items.filter(
      (i) => i.linkType === 'complete_playlist',
    );
    const chapterLectures = items.filter((i) => i.linkType === 'chapter_wise');

    return {
      classes,
      completePlaylists,
      chapterLectures,
      playlists: items,
    };
  }
}