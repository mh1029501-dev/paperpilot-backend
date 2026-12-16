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

type LectureLinkType = 'complete_playlist' | 'chapter_wise' | 'uploaded_video';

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

  private normalizeLinkType(
    raw: any,
    fallback: LectureLinkType = 'complete_playlist',
  ): LectureLinkType {
    const val = String(raw || '').trim().toLowerCase();
    if (val === 'uploaded_video') return 'uploaded_video';
    if (val === 'chapter_wise') return 'chapter_wise';
    if (val === 'complete_playlist') return 'complete_playlist';
    return fallback;
  }

  private validateUploadedVideoUrl(rawUrl: string): string {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) {
      throw new BadRequestException(
        'Please upload a lecture video file first.',
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException('Invalid uploaded video URL.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BadRequestException(
        'Uploaded video URL must be a valid HTTP/HTTPS link.',
      );
    }
    return trimmed;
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
    linkType: LectureLinkType;
    className: string;
    subjectName: string;
    bookName: string;
    bookId?: string;
    chapterName?: string;
    youtubeUrl?: string;
    videoUrl?: string;
  }): string {
    const norm = (s: string) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');

    if (params.linkType === 'uploaded_video') {
      return `uploaded_video::${norm(params.className)}::${norm(params.subjectName)}::${norm(params.bookId || params.bookName)}::${norm(params.chapterName || '')}::${norm(params.videoUrl || '')}`;
    }

    if (params.linkType === 'chapter_wise') {
      return `chapter_wise::${norm(params.className)}::${norm(params.subjectName)}::${norm(params.chapterName || '')}::${norm(params.youtubeUrl || '')}`;
    }

    return `${norm(params.className)}::${norm(params.subjectName)}::${norm(params.bookName)}`;
  }

  private serializeItem(doc: any): any {
    const linkType = this.normalizeLinkType(doc.linkType, 'complete_playlist');
    const youtubeUrl =
      linkType === 'uploaded_video'
        ? ''
        : doc.youtubeUrl || doc.playlistUrl || '';
    const videoUrl =
      linkType === 'uploaded_video' ? doc.videoUrl || '' : '';
    const topic = String(doc.topic || '').trim();
    const description = String(doc.description || '').trim();
    const lectureTitle =
      doc.lectureTitle || doc.playlistTitle || topic || '';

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
      topic,
      description,
      lectureTitle,
      playlistTitle: lectureTitle,
      youtubeUrl,
      playlistUrl: youtubeUrl,
      playlistId: linkType === 'uploaded_video' ? '' : doc.playlistId || '',
      videoUrl,
      fileName: doc.fileName || '',
      cloudinaryPublicId: doc.cloudinaryPublicId || '',
      isActive: doc.isActive !== false,
      createdAt: doc.createdAt || null,
      updatedAt: doc.updatedAt || null,
    };
  }

  private async buildAcademicTree(): Promise<any[]> {
    const [classes, subjects, books, chapters] = await Promise.all([
      this.classModel.find({ isActive: true }).sort({ order: 1 }).lean(),
      this.subjectModel.find({ isActive: true }).sort({ name: 1 }).lean(),
      this.bookModel
        .find({ isPublished: { $ne: false } })
        .sort({ createdAt: -1 })
        .lean(),
      this.chapterModel.find().sort({ number: 1 }).lean(),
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

          const subjectAllChapters = chapters
            .filter((ch: any) => ch.subjectId?.toString() === subId)
            .sort((a: any, b: any) => (a.number || 0) - (b.number || 0));

          const subBooks = books
            .filter(
              (b: any) =>
                b.classId?.toString() === clsId &&
                b.subjectId?.toString() === subId,
            )
            .map((b: any) => {
              const bId = b._id.toString();
              const bookOwnChapters = subjectAllChapters
                .filter((ch: any) => ch.bookId?.toString() === bId)
                .map((ch: any) => ({
                  id: ch._id.toString(),
                  number: ch.number,
                  title: ch.title,
                  bookId: bId,
                  startPdfPage: ch.startPdfPage || null,
                  endPdfPage: ch.endPdfPage || null,
                }));

              return {
                id: bId,
                title: b.title,
                board: b.board || '',
                pdfUrl: b.pdfUrl || '',
                isUploaded: true,
                chapters: bookOwnChapters,
              };
            });

          const fallbackBook = {
            id: '',
            title: `${clsName} ${sub.name} Textbook (Standard)`,
            board: '',
            pdfUrl: sub.bookPdfUrl || '',
            isUploaded: false,
            chapters: subjectAllChapters
              .filter((ch: any) => !ch.bookId)
              .map((ch: any) => ({
                id: ch._id.toString(),
                number: ch.number,
                title: ch.title,
                bookId: '',
                startPdfPage: ch.startPdfPage || null,
                endPdfPage: ch.endPdfPage || null,
              })),
          };

          const resolvedBooks = subBooks.length > 0 ? subBooks : [fallbackBook];

          // Prefer chapters explicitly linked to an uploaded book; keep legacy fallback if none linked
          const linkedChapters = subjectAllChapters.filter((ch: any) =>
            subBooks.some((b: any) => b.id === ch.bookId?.toString()),
          );
          const effectiveChapters =
            linkedChapters.length > 0 ? linkedChapters : subjectAllChapters;

          const subChapters = effectiveChapters.map((ch: any) => ({
            id: ch._id.toString(),
            number: ch.number,
            title: ch.title,
            bookId: ch.bookId ? ch.bookId.toString() : '',
            startPdfPage: ch.startPdfPage || null,
            endPdfPage: ch.endPdfPage || null,
          }));

          return {
            id: subId,
            name: sub.name,
            hasUploadedBooks: subBooks.length > 0,
            books: resolvedBooks,
            chapters: subChapters,
          };
        });

      return {
        id: clsId,
        name: clsName,
        subtitle: cls.subtitle || '',
        hasUploadedBooks: clsSubjects.some((s: any) => s.hasUploadedBooks),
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
    const bookIdStr = String(body?.bookId || '').trim();
    const bookName =
      String(body?.bookName || '').trim() ||
      `${className} ${subjectName} Textbook (Standard)`;
    const linkType = this.normalizeLinkType(body?.linkType, 'complete_playlist');

    if (!ALLOWED_CLASSES.includes(className)) {
      throw new BadRequestException(
        'Please select Class 9, Class 10, Class 11, or Class 12.',
      );
    }
    if (!subjectName) {
      throw new BadRequestException('Subject is required.');
    }

    let youtubeUrl = '';
    let mediaId = '';
    let videoUrl = '';
    let fileName = '';
    let cloudinaryPublicId = '';

    if (linkType === 'uploaded_video') {
      videoUrl = this.validateUploadedVideoUrl(body?.videoUrl);
      fileName = String(body?.fileName || '').trim();
      cloudinaryPublicId = String(body?.cloudinaryPublicId || '').trim();
    } else {
      const yt = this.extractYouTubeMeta(
        body?.youtubeUrl || body?.playlistUrl,
        linkType,
      );
      youtubeUrl = yt.url;
      mediaId = yt.mediaId;
    }

    let chapterId = '';
    let chapterNumber: any = null;
    let chapterName = '';

    if (linkType === 'chapter_wise' || linkType === 'uploaded_video') {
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
          linkType === 'uploaded_video'
            ? 'Please select a textbook chapter for the uploaded lecture video.'
            : 'Please select a chapter for Chapter-Wise Lecture.',
        );
      }
    }

    const topic = String(body?.topic || '').trim();
    const description = String(body?.description || '').trim();

    if (linkType === 'uploaded_video' && !topic) {
      throw new BadRequestException(
        'Please enter the Topic manually for this lecture video.',
      );
    }

    const rawTitle = String(
      body?.lectureTitle || body?.playlistTitle || body?.title || '',
    ).trim();

    const finalTitle =
      rawTitle ||
      (linkType === 'uploaded_video'
        ? topic
        : linkType === 'complete_playlist'
          ? `${className} ${subjectName} Complete Playlist`
          : topic || `${chapterName} — Lecture`);

    const uniqueKey = this.buildUniqueKey({
      linkType,
      className,
      subjectName,
      bookName,
      bookId: bookIdStr,
      chapterName,
      youtubeUrl,
      videoUrl,
    });

    const existing = await this.playlistModel.findOne({ uniqueKey }).lean();
    if (existing) {
      throw new ConflictException(
        linkType === 'complete_playlist'
          ? `A Complete Subject Playlist already exists for ${className} ${subjectName} (${bookName}). Edit it instead.`
          : linkType === 'uploaded_video'
            ? 'This exact video lecture is already saved for this chapter.'
            : 'This exact YouTube link is already added to this chapter.',
      );
    }

    const bookObjectId =
      bookIdStr && Types.ObjectId.isValid(bookIdStr)
        ? new Types.ObjectId(bookIdStr)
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
      description,
      lectureTitle: finalTitle,
      playlistTitle: finalTitle,
      youtubeUrl,
      playlistUrl: youtubeUrl,
      playlistId: mediaId,
      videoUrl,
      fileName,
      cloudinaryPublicId,
      uniqueKey,
      isActive: true,
      isSystemMarker: false,
    });

    const serialized = this.serializeItem(created.toObject());
    return {
      ok: true,
      message:
        linkType === 'uploaded_video'
          ? 'Recorded lecture video uploaded and saved successfully!'
          : linkType === 'complete_playlist'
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

    const existingLinkType = this.normalizeLinkType(
      doc.linkType,
      'complete_playlist',
    );
    const linkType = this.normalizeLinkType(body?.linkType, existingLinkType);

    let youtubeUrl = '';
    let mediaId = '';
    let videoUrl = '';
    let fileName = doc.fileName || '';
    let cloudinaryPublicId = doc.cloudinaryPublicId || '';

    if (linkType === 'uploaded_video') {
      videoUrl = this.validateUploadedVideoUrl(
        body?.videoUrl ?? doc.videoUrl ?? '',
      );
      if (body?.fileName !== undefined) {
        fileName = String(body.fileName || '').trim();
      }
      if (body?.cloudinaryPublicId !== undefined) {
        cloudinaryPublicId = String(body.cloudinaryPublicId || '').trim();
      }
    } else {
      const yt = this.extractYouTubeMeta(
        body?.youtubeUrl ?? body?.playlistUrl ?? doc.youtubeUrl ?? doc.playlistUrl,
        linkType,
      );
      youtubeUrl = yt.url;
      mediaId = yt.mediaId;
      videoUrl = '';
      fileName = '';
      cloudinaryPublicId = '';
    }

    let chapterId = '';
    let chapterNumber: any = null;
    let chapterName = '';

    if (linkType === 'chapter_wise' || linkType === 'uploaded_video') {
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
          linkType === 'uploaded_video'
            ? 'Please select a textbook chapter for the uploaded lecture video.'
            : 'Please select a chapter for Chapter-Wise Lecture.',
        );
      }
    }

    const topic =
      body?.topic !== undefined
        ? String(body.topic || '').trim()
        : String(doc.topic || '').trim();

    const description =
      body?.description !== undefined
        ? String(body.description || '').trim()
        : String(doc.description || '').trim();

    if (linkType === 'uploaded_video' && !topic) {
      throw new BadRequestException(
        'Please enter the Topic manually for this lecture video.',
      );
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
      (linkType === 'uploaded_video' && body?.topic !== undefined && !body?.lectureTitle
        ? topic
        : rawTitle) ||
      (linkType === 'uploaded_video'
        ? topic
        : linkType === 'complete_playlist'
          ? `${className} ${subjectName} Complete Playlist`
          : topic || `${chapterName} — Lecture`);

    const resolvedBookIdStr =
      body?.bookId !== undefined
        ? String(body.bookId || '').trim()
        : doc.bookId
          ? doc.bookId.toString()
          : '';

    const uniqueKey = this.buildUniqueKey({
      linkType,
      className,
      subjectName,
      bookName,
      bookId: resolvedBookIdStr,
      chapterName,
      youtubeUrl,
      videoUrl,
    });

    const duplicate = await this.playlistModel
      .findOne({ uniqueKey, _id: { $ne: doc._id } })
      .lean();
    if (duplicate) {
      throw new ConflictException(
        'Another entry with this exact video/link already exists.',
      );
    }

    doc.className = className;
    doc.subjectName = subjectName;
    if (body?.bookId !== undefined) {
      doc.bookId =
        resolvedBookIdStr && Types.ObjectId.isValid(resolvedBookIdStr)
          ? new Types.ObjectId(resolvedBookIdStr)
          : null;
    }
    doc.bookName = bookName;
    doc.linkType = linkType;
    doc.chapterId = chapterId;
    doc.chapterNumber = chapterNumber;
    doc.chapterName = chapterName;
    doc.topic = topic;
    doc.description = description;
    doc.lectureTitle = finalTitle;
    doc.playlistTitle = finalTitle;
    doc.youtubeUrl = youtubeUrl;
    doc.playlistUrl = youtubeUrl;
    doc.playlistId = mediaId;
    doc.videoUrl = videoUrl;
    doc.fileName = fileName;
    doc.cloudinaryPublicId = cloudinaryPublicId;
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
        .sort({ chapterNumber: 1, createdAt: -1 })
        .lean(),
    ]);

    const items = docs.map((d: any) => this.serializeItem(d));
    const completePlaylists = items.filter(
      (i) => i.linkType === 'complete_playlist',
    );
    const chapterLectures = items.filter((i) => i.linkType === 'chapter_wise');
    const uploadedVideos = items.filter((i) => i.linkType === 'uploaded_video');

    return {
      classes,
      completePlaylists,
      chapterLectures,
      uploadedVideos,
      playlists: items,
    };
  }
}