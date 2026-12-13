import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  YoutubePlaylist,
  YoutubePlaylistDocument,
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
    @InjectModel(YoutubePlaylist.name)
    private playlistModel: Model<YoutubePlaylistDocument>,
    @InjectModel(ClassLevel.name)
    private classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name)
    private subjectModel: Model<SubjectDocument>,
    @InjectModel(Book.name)
    private bookModel: Model<BookDocument>,
    @InjectModel(Chapter.name)
    private chapterModel: Model<ChapterDocument>,
  ) {}

  private normalizeClassName(name: string): string {
    const clean = String(name || '').trim();
    const match = clean.match(/(\d+)/);
    if (match && ['9', '10', '11', '12'].includes(match[1])) {
      return `Class ${match[1]}`;
    }
    return clean;
  }

  private parseFilterArgs(arg1?: any, arg2?: any, arg3?: any): any {
    if (arg1 && typeof arg1 === 'object') {
      return arg1;
    }
    // Supports (userId, className, subjectName)
    if (arg3 !== undefined || (typeof arg1 === 'string' && Types.ObjectId.isValid(arg1))) {
      return {
        className: typeof arg2 === 'string' ? arg2 : undefined,
        subjectName: typeof arg3 === 'string' ? arg3 : undefined,
      };
    }
    // Supports (className, subjectName)
    return {
      className: typeof arg1 === 'string' ? arg1 : undefined,
      subjectName: typeof arg2 === 'string' ? arg2 : undefined,
    };
  }

  private validateYouTubeUrl(
    rawUrl: string,
    linkType: 'complete_playlist' | 'chapter_wise',
  ): string {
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
    const isYouTubeHost =
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'youtu.be' ||
      host === 'music.youtube.com';

    if (!isYouTubeHost) {
      throw new BadRequestException(
        'Only valid YouTube links (youtube.com or youtu.be) are allowed.',
      );
    }

    if (linkType === 'complete_playlist') {
      const listId = parsed.searchParams.get('list');
      if (!listId) {
        throw new BadRequestException(
          'Complete Subject Playlist must be a valid YouTube playlist URL containing list=...',
        );
      }
      return trimmed;
    }

    const hasVideoId =
      Boolean(parsed.searchParams.get('v')) ||
      host === 'youtu.be' ||
      parsed.pathname.startsWith('/shorts/') ||
      parsed.pathname.startsWith('/live/') ||
      parsed.pathname.startsWith('/embed/');
    const hasListId = Boolean(parsed.searchParams.get('list'));

    if (!hasVideoId && !hasListId) {
      throw new BadRequestException(
        'Please provide a valid YouTube video URL or YouTube playlist URL.',
      );
    }

    return trimmed;
  }

  private serializeItem(doc: any): any {
    const linkType =
      doc.linkType === 'chapter_wise' ? 'chapter_wise' : 'complete_playlist';
    const youtubeUrl = doc.youtubeUrl || doc.playlistUrl || '';
    const lectureTitle =
      doc.lectureTitle ||
      doc.title ||
      (linkType === 'complete_playlist'
        ? `${doc.className} ${doc.subjectName} Complete Playlist`
        : `${doc.chapterName || 'Chapter'} Lecture`);

    return {
      id: doc._id.toString(),
      classId: doc.classId || '',
      className: this.normalizeClassName(doc.className),
      subjectId: doc.subjectId || '',
      subjectName: doc.subjectName || '',
      bookId: doc.bookId || '',
      bookName: doc.bookName || `${doc.className} ${doc.subjectName} Textbook`,
      chapterId: doc.chapterId || null,
      chapterNumber:
        typeof doc.chapterNumber === 'number' ? doc.chapterNumber : null,
      chapterName: doc.chapterName || null,
      linkType,
      lectureTitle,
      title: lectureTitle,
      youtubeUrl,
      playlistUrl: youtubeUrl,
      isPublished: doc.isPublished !== false,
      createdAt: doc.createdAt || null,
      updatedAt: doc.updatedAt || null,
    };
  }

  private async buildAcademicTree(): Promise<any[]> {
    const [classes, subjects, books, chapters] = await Promise.all([
      this.classModel.find({ isActive: true }).sort({ order: 1 }).lean(),
      this.subjectModel.find({ isActive: true }).sort({ name: 1 }).lean(),
      this.bookModel.find().sort({ createdAt: -1 }).lean(),
      this.chapterModel.find().sort({ order: 1, number: 1 }).lean(),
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
            .map((b: any) => ({
              id: b._id.toString(),
              title: b.title,
              pdfUrl: b.pdfUrl || '',
            }));

          const fallbackBook = {
            id: '',
            title: `${clsName} ${sub.name} Textbook`,
            pdfUrl: sub.bookPdfUrl || '',
          };

          const resolvedBooks = subBooks.length > 0 ? subBooks : [fallbackBook];

          const subChapters = chapters
            .filter((ch: any) => ch.subjectId?.toString() === subId)
            .sort((a: any, b: any) => {
              const ordA =
                typeof a.order === 'number' && a.order > 0
                  ? a.order
                  : a.number || 0;
              const ordB =
                typeof b.order === 'number' && b.order > 0
                  ? b.order
                  : b.number || 0;
              if (ordA !== ordB) return ordA - ordB;
              return (a.number || 0) - (b.number || 0);
            })
            .map((ch: any) => ({
              id: ch._id.toString(),
              number: ch.number,
              title: ch.title,
              bookId: ch.bookId ? ch.bookId.toString() : '',
            }));

          return {
            id: subId,
            name: sub.name,
            books: resolvedBooks,
            chapters: subChapters,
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

  async getAdminPlaylists(arg1?: any, arg2?: any, arg3?: any): Promise<any> {
    const filters = this.parseFilterArgs(arg1, arg2, arg3);

    const query: any = { isSystemMarker: { $ne: true } };

    if (filters.className) {
      query.className = this.normalizeClassName(filters.className);
    }
    if (filters.subjectName) {
      query.subjectName = String(filters.subjectName).trim();
    }
    if (filters.bookName) {
      query.bookName = String(filters.bookName).trim();
    }
    if (
      filters.linkType === 'complete_playlist' ||
      filters.linkType === 'chapter_wise'
    ) {
      if (filters.linkType === 'complete_playlist') {
        query.$or = [
          { linkType: 'complete_playlist' },
          { linkType: { $exists: false } },
        ];
      } else {
        query.linkType = 'chapter_wise';
      }
    }

    const docs = await this.playlistModel
      .find(query)
      .sort({ linkType: 1, chapterNumber: 1, createdAt: -1 })
      .lean();

    const items = docs.map((d: any) => this.serializeItem(d));

    return {
      playlists: items,
      items,
    };
  }

  async createPlaylist(body: any, _userId?: any): Promise<any> {
    const className = this.normalizeClassName(body?.className || body?.class);
    const subjectName = String(body?.subjectName || body?.subject || '').trim();
    const bookName =
      String(body?.bookName || '').trim() ||
      `${className} ${subjectName} Textbook`;
    const linkType: 'complete_playlist' | 'chapter_wise' =
      body?.linkType === 'chapter_wise' ? 'chapter_wise' : 'complete_playlist';

    if (!ALLOWED_CLASSES.includes(className)) {
      throw new BadRequestException(
        'Please select a valid class (Class 9, Class 10, Class 11, or Class 12).',
      );
    }
    if (!subjectName) {
      throw new BadRequestException('Subject is required.');
    }

    const youtubeUrl = this.validateYouTubeUrl(
      body?.youtubeUrl || body?.playlistUrl,
      linkType,
    );

    let chapterId: string | null = null;
    let chapterNumber: number | null = null;
    let chapterName: string | null = null;

    if (linkType === 'chapter_wise') {
      chapterId = body?.chapterId ? String(body.chapterId).trim() : null;
      chapterNumber =
        body?.chapterNumber !== undefined &&
        body?.chapterNumber !== null &&
        body?.chapterNumber !== ''
          ? Number(body.chapterNumber)
          : null;
      chapterName = String(body?.chapterName || '').trim() || null;

      if (chapterId && Types.ObjectId.isValid(chapterId)) {
        const chDoc: any = await this.chapterModel.findById(chapterId).lean();
        if (chDoc) {
          chapterNumber = chDoc.number;
          chapterName = chDoc.title;
        }
      }

      if (!chapterName) {
        throw new BadRequestException(
          'Please select a chapter for a Chapter-Wise Lecture.',
        );
      }
    }

    const rawTitle = String(body?.lectureTitle || body?.title || '').trim();
    const lectureTitle =
      rawTitle ||
      (linkType === 'complete_playlist'
        ? `${className} ${subjectName} Complete Playlist`
        : `${chapterName} — Video Lecture`);

    if (linkType === 'complete_playlist') {
      const existing = await this.playlistModel.findOne({
        isSystemMarker: { $ne: true },
        className,
        subjectName,
        bookName,
        $or: [
          { linkType: 'complete_playlist' },
          { linkType: { $exists: false } },
        ],
      });
      if (existing) {
        throw new ConflictException(
          `A Complete Subject Playlist already exists for ${className} ${subjectName} (${bookName}). Please edit it instead.`,
        );
      }
    } else {
      const existingSameUrl = await this.playlistModel.findOne({
        isSystemMarker: { $ne: true },
        className,
        subjectName,
        linkType: 'chapter_wise',
        chapterName,
        $or: [{ youtubeUrl }, { playlistUrl: youtubeUrl }],
      });
      if (existingSameUrl) {
        throw new ConflictException(
          'This exact YouTube link is already added to this chapter.',
        );
      }
    }

    const created = await this.playlistModel.create({
      classId: String(body?.classId || '').trim(),
      className,
      subjectId: String(body?.subjectId || '').trim(),
      subjectName,
      bookId: String(body?.bookId || '').trim(),
      bookName,
      chapterId,
      chapterNumber,
      chapterName,
      linkType,
      lectureTitle,
      title: lectureTitle,
      youtubeUrl,
      playlistUrl: youtubeUrl,
      isPublished: body?.isPublished !== false,
      isSystemMarker: false,
    });

    const serialized = this.serializeItem(created.toObject());
    return {
      ok: true,
      message:
        linkType === 'complete_playlist'
          ? 'Complete Subject Playlist saved successfully!'
          : 'Chapter-Wise Lecture link saved successfully!',
      playlist: serialized,
      item: serialized,
    };
  }

  async updatePlaylist(id: string, body: any, _userId?: any): Promise<any> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid recorded lecture ID.');
    }

    const existing = await this.playlistModel.findById(id);
    if (!existing || existing.isSystemMarker) {
      throw new NotFoundException('Recorded lecture entry not found.');
    }

    const className = body?.className
      ? this.normalizeClassName(body.className)
      : existing.className;
    const subjectName =
      body?.subjectName !== undefined
        ? String(body.subjectName).trim()
        : existing.subjectName;
    const bookName =
      body?.bookName !== undefined
        ? String(body.bookName).trim() || `${className} ${subjectName} Textbook`
        : existing.bookName;

    const linkType: 'complete_playlist' | 'chapter_wise' =
      body?.linkType === 'chapter_wise'
        ? 'chapter_wise'
        : body?.linkType === 'complete_playlist'
        ? 'complete_playlist'
        : existing.linkType === 'chapter_wise'
        ? 'chapter_wise'
        : 'complete_playlist';

    const youtubeUrl = this.validateYouTubeUrl(
      body?.youtubeUrl ??
        body?.playlistUrl ??
        existing.youtubeUrl ??
        existing.playlistUrl,
      linkType,
    );

    let chapterId: string | null = null;
    let chapterNumber: number | null = null;
    let chapterName: string | null = null;

    if (linkType === 'chapter_wise') {
      chapterId =
        body?.chapterId !== undefined
          ? String(body.chapterId || '').trim() || null
          : existing.chapterId || null;
      chapterNumber =
        body?.chapterNumber !== undefined && body?.chapterNumber !== ''
          ? Number(body.chapterNumber)
          : existing.chapterNumber;
      chapterName =
        body?.chapterName !== undefined
          ? String(body.chapterName || '').trim() || null
          : existing.chapterName || null;

      if (chapterId && Types.ObjectId.isValid(chapterId)) {
        const chDoc: any = await this.chapterModel.findById(chapterId).lean();
        if (chDoc) {
          chapterNumber = chDoc.number;
          chapterName = chDoc.title;
        }
      }

      if (!chapterName) {
        throw new BadRequestException(
          'Please select a chapter for a Chapter-Wise Lecture.',
        );
      }
    }

    const rawTitle = String(
      body?.lectureTitle ??
        body?.title ??
        existing.lectureTitle ??
        existing.title ??
        '',
    ).trim();
    const lectureTitle =
      rawTitle ||
      (linkType === 'complete_playlist'
        ? `${className} ${subjectName} Complete Playlist`
        : `${chapterName} — Video Lecture`);

    existing.classId =
      body?.classId !== undefined
        ? String(body.classId).trim()
        : existing.classId;
    existing.className = className;
    existing.subjectId =
      body?.subjectId !== undefined
        ? String(body.subjectId).trim()
        : existing.subjectId;
    existing.subjectName = subjectName;
    existing.bookId =
      body?.bookId !== undefined ? String(body.bookId).trim() : existing.bookId;
    existing.bookName = bookName;
    existing.chapterId = chapterId;
    existing.chapterNumber = chapterNumber;
    existing.chapterName = chapterName;
    existing.linkType = linkType;
    existing.lectureTitle = lectureTitle;
    existing.title = lectureTitle;
    existing.youtubeUrl = youtubeUrl;
    existing.playlistUrl = youtubeUrl;
    if (body?.isPublished !== undefined) {
      existing.isPublished = Boolean(body.isPublished);
    }

    await existing.save();
    const serialized = this.serializeItem(existing.toObject());

    return {
      ok: true,
      message: 'Recorded lecture updated successfully!',
      playlist: serialized,
      item: serialized,
    };
  }

  async deletePlaylist(id: string): Promise<any> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid recorded lecture ID.');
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

  async getStudentPlaylists(arg1?: any, arg2?: any, arg3?: any): Promise<any> {
    const filters = this.parseFilterArgs(arg1, arg2, arg3);

    const query: any = {
      isPublished: { $ne: false },
      isSystemMarker: { $ne: true },
    };

    if (filters.className) {
      query.className = this.normalizeClassName(filters.className);
    }
    if (filters.subjectName) {
      query.subjectName = String(filters.subjectName).trim();
    }

    const [classesTree, docs] = await Promise.all([
      this.buildAcademicTree(),
      this.playlistModel
        .find(query)
        .sort({ chapterNumber: 1, createdAt: 1 })
        .lean(),
    ]);

    const items = docs.map((d: any) => this.serializeItem(d));
    const completePlaylists = items.filter(
      (x) => x.linkType === 'complete_playlist',
    );
    const chapterLectures = items.filter((x) => x.linkType === 'chapter_wise');

    return {
      classes: classesTree,
      completePlaylists,
      chapterLectures,
      playlists: items,
    };
  }
}