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
  StudentProfile,
  StudentProfileDocument,
} from '../schemas/schemas';

export const ALLOWED_CLASSES = ['Class 9', 'Class 10', 'Class 11', 'Class 12'];

export const ALLOWED_SUBJECTS = [
  'Physics',
  'Biology',
  'Chemistry',
  'Mathematics',
  'Computer Science',
  'English',
  'Urdu',
  'Pakistan Studies',
  'Islamiat',
];

const INITIAL_TEST_PLAYLIST_URL =
  'https://youtube.com/playlist?list=PLZy2vTiqUbUjJXQWA4PlZ1ORIPiowpJiI&si=e4jnnYUTCLkn48cH';

@Injectable()
export class PlaylistsService {
  constructor(
    @InjectModel(SubjectPlaylist.name)
    private playlistModel: Model<SubjectPlaylistDocument>,
    @InjectModel(Book.name)
    private bookModel: Model<BookDocument>,
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
  ) {}

  private validateYoutubePlaylistUrl(rawUrl: string): {
    playlistUrl: string;
    playlistId: string;
  } {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) {
      throw new BadRequestException('YouTube playlist URL is required.');
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException(
        'Please enter a valid YouTube playlist URL (e.g. https://youtube.com/playlist?list=...).',
      );
    }

    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new BadRequestException('URL must start with https:// or http://');
    }

    const host = parsed.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
    const isYoutubeHost =
      host === 'youtube.com' ||
      host === 'youtu.be' ||
      host === 'music.youtube.com';

    if (!isYoutubeHost) {
      throw new BadRequestException(
        'Only valid YouTube playlist URLs (youtube.com / youtu.be) are allowed.',
      );
    }

    const listId = (parsed.searchParams.get('list') || '').trim();
    if (!listId || !/^[a-zA-Z0-9_-]{10,}$/.test(listId)) {
      throw new BadRequestException(
        'Invalid YouTube playlist URL. Make sure the link contains a valid "list=" playlist ID.',
      );
    }

    return {
      playlistUrl: trimmed,
      playlistId: listId,
    };
  }

  private buildUniqueKey(
    className: string,
    subjectName: string,
    bookName: string,
  ): string {
    return [className, subjectName, bookName]
      .map((s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' '))
      .join('::');
  }

  private serializePlaylist(doc: any) {
    return {
      id: String(doc._id),
      class: doc.className,
      className: doc.className,
      subject: doc.subjectName,
      subjectName: doc.subjectName,
      bookId: doc.bookId ? String(doc.bookId) : null,
      bookName: doc.bookName,
      playlistTitle: doc.playlistTitle,
      playlistUrl: doc.playlistUrl,
      playlistId: doc.playlistId,
      isActive: doc.isActive !== false,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  private async ensureInitialSeed(): Promise<void> {
    const marker = await this.playlistModel
      .findOne({ uniqueKey: '__INITIAL_SEED_DONE__' })
      .lean();
    if (marker) return;

    try {
      await this.playlistModel.create({
        className: '__SYSTEM__',
        subjectName: '__SYSTEM__',
        bookName: '__SYSTEM__',
        playlistTitle: '__SYSTEM__',
        playlistUrl: INITIAL_TEST_PLAYLIST_URL,
        playlistId: 'SYSTEM',
        uniqueKey: '__INITIAL_SEED_DONE__',
        isActive: false,
        isSystemMarker: true,
      });

      const { playlistUrl, playlistId } = this.validateYoutubePlaylistUrl(
        INITIAL_TEST_PLAYLIST_URL,
      );
      const uniqueKey = this.buildUniqueKey(
        'Class 9',
        'Physics',
        'Class 9 Physics Textbook',
      );

      const exists = await this.playlistModel.findOne({ uniqueKey }).lean();
      if (!exists) {
        const matchedBook: any = await this.bookModel
          .findOne({
            className: /^Class 9$/i,
            subjectName: /^Physics$/i,
          })
          .lean();

        await this.playlistModel.create({
          className: 'Class 9',
          subjectName: 'Physics',
          bookId: matchedBook?._id || null,
          bookName: matchedBook?.title || 'Class 9 Physics Textbook',
          playlistTitle: 'Complete Class 9 Physics Video Lectures',
          playlistUrl,
          playlistId,
          uniqueKey,
          isActive: true,
          isSystemMarker: false,
        });
      }
    } catch {
      // Ignore race condition on concurrent cold starts
    }
  }

  async getStudentPlaylists(
    userId: string,
    className?: string,
    subjectName?: string,
  ): Promise<any> {
    await this.ensureInitialSeed();

    const profile: any = userId
      ? await this.profileModel.findOne({ userId: new Types.ObjectId(userId) }).lean()
      : null;

    const filter: any = {
      isSystemMarker: { $ne: true },
      isActive: { $ne: false },
    };
    if (className && className !== 'ALL') {
      filter.className = new RegExp(`^${className.trim()}$`, 'i');
    }
    if (subjectName && subjectName !== 'ALL') {
      filter.subjectName = new RegExp(`^${subjectName.trim()}$`, 'i');
    }

    const docs = await this.playlistModel
      .find(filter)
      .sort({ className: 1, subjectName: 1, createdAt: -1 })
      .lean();

    const books = await this.bookModel
      .find({ isPublished: { $ne: false } })
      .select('_id title className subjectName pdfUrl board edition')
      .lean();

    const bookPdfMap = new Map<string, any>();
    books.forEach((b: any) => {
      bookPdfMap.set(String(b._id), b);
      const key = `${String(b.className || '').toLowerCase()}::${String(b.subjectName || '').toLowerCase()}`;
      if (!bookPdfMap.has(key)) bookPdfMap.set(key, b);
    });

    const playlists = docs.map((d: any) => {
      const base = this.serializePlaylist(d);
      const matchedBook =
        (base.bookId && bookPdfMap.get(base.bookId)) ||
        bookPdfMap.get(
          `${base.className.toLowerCase()}::${base.subjectName.toLowerCase()}`,
        );
      return {
        ...base,
        bookPdfUrl: matchedBook?.pdfUrl || null,
      };
    });

    const subjectSet = new Set<string>(ALLOWED_SUBJECTS);
    playlists.forEach((p) => subjectSet.add(p.subjectName));

    return {
      activeClassName: profile?.className || 'Class 9',
      classes: ALLOWED_CLASSES,
      subjects: Array.from(subjectSet),
      playlists,
    };
  }

  async getAdminPlaylists(): Promise<any> {
    await this.ensureInitialSeed();

    const docs = await this.playlistModel
      .find({ isSystemMarker: { $ne: true } })
      .sort({ createdAt: -1 })
      .lean();

    const books = await this.bookModel
      .find({})
      .select('_id title className subjectName board edition')
      .sort({ className: 1, subjectName: 1, title: 1 })
      .lean();

    return {
      classes: ALLOWED_CLASSES,
      subjects: ALLOWED_SUBJECTS,
      books: books.map((b: any) => ({
        id: String(b._id),
        title: b.title,
        className: b.className,
        subjectName: b.subjectName,
        board: b.board || '',
        edition: b.edition || '',
      })),
      playlists: docs.map((d) => this.serializePlaylist(d)),
    };
  }

  async createPlaylist(body: any): Promise<any> {
    await this.ensureInitialSeed();

    const className = String(body?.className || body?.class || '').trim();
    const subjectName = String(body?.subjectName || body?.subject || '').trim();
    let bookName = String(body?.bookName || '').trim();
    const bookIdRaw = body?.bookId ? String(body.bookId).trim() : '';

    if (!className) {
      throw new BadRequestException('Please select a Class.');
    }
    if (!subjectName) {
      throw new BadRequestException('Please select a Subject.');
    }

    let bookObjectId: Types.ObjectId | null = null;
    if (bookIdRaw && Types.ObjectId.isValid(bookIdRaw)) {
      const bookDoc: any = await this.bookModel.findById(bookIdRaw).lean();
      if (bookDoc) {
        bookObjectId = bookDoc._id;
        if (!bookName) bookName = bookDoc.title;
      }
    }

    if (!bookName) {
      bookName = `${className} ${subjectName} Textbook`;
    }

    const { playlistUrl, playlistId } = this.validateYoutubePlaylistUrl(
      body?.playlistUrl,
    );

    const playlistTitle =
      String(body?.playlistTitle || '').trim() ||
      `Complete ${className} ${subjectName} Playlist`;

    const uniqueKey = this.buildUniqueKey(className, subjectName, bookName);
    const duplicate = await this.playlistModel
      .findOne({ uniqueKey, isSystemMarker: { $ne: true } })
      .lean();

    if (duplicate) {
      throw new ConflictException(
        `A playlist already exists for ${className} • ${subjectName} • ${bookName}. Please edit the existing playlist instead.`,
      );
    }

    const created = await this.playlistModel.create({
      className,
      subjectName,
      bookId: bookObjectId,
      bookName,
      playlistTitle,
      playlistUrl,
      playlistId,
      uniqueKey,
      isActive: body?.isActive !== false,
      isSystemMarker: false,
    });

    return {
      message: 'YouTube playlist saved successfully!',
      playlist: this.serializePlaylist(created),
    };
  }

  async updatePlaylist(id: string, body: any): Promise<any> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid playlist ID.');
    }

    const existing = await this.playlistModel.findOne({
      _id: new Types.ObjectId(id),
      isSystemMarker: { $ne: true },
    });

    if (!existing) {
      throw new NotFoundException('Playlist not found.');
    }

    const className = String(
      body?.className || body?.class || existing.className,
    ).trim();
    const subjectName = String(
      body?.subjectName || body?.subject || existing.subjectName,
    ).trim();
    let bookName = String(body?.bookName || existing.bookName).trim();

    let bookObjectId: Types.ObjectId | null = existing.bookId || null;
    if (body?.bookId !== undefined) {
      if (body.bookId && Types.ObjectId.isValid(String(body.bookId))) {
        const bookDoc: any = await this.bookModel
          .findById(String(body.bookId))
          .lean();
        if (bookDoc) {
          bookObjectId = bookDoc._id;
          if (!body?.bookName) bookName = bookDoc.title;
        }
      } else {
        bookObjectId = null;
      }
    }

    if (!bookName) {
      bookName = `${className} ${subjectName} Textbook`;
    }

    const { playlistUrl, playlistId } = this.validateYoutubePlaylistUrl(
      body?.playlistUrl ?? existing.playlistUrl,
    );

    const playlistTitle =
      String(body?.playlistTitle ?? existing.playlistTitle).trim() ||
      `Complete ${className} ${subjectName} Playlist`;

    const uniqueKey = this.buildUniqueKey(className, subjectName, bookName);
    const conflict = await this.playlistModel
      .findOne({
        uniqueKey,
        _id: { $ne: existing._id },
        isSystemMarker: { $ne: true },
      })
      .lean();

    if (conflict) {
      throw new ConflictException(
        `Another playlist already exists for ${className} • ${subjectName} • ${bookName}.`,
      );
    }

    existing.className = className;
    existing.subjectName = subjectName;
    existing.bookId = bookObjectId;
    existing.bookName = bookName;
    existing.playlistTitle = playlistTitle;
    existing.playlistUrl = playlistUrl;
    existing.playlistId = playlistId;
    existing.uniqueKey = uniqueKey;
    if (body?.isActive !== undefined) {
      existing.isActive = Boolean(body.isActive);
    }

    await existing.save();

    return {
      message: 'YouTube playlist updated successfully!',
      playlist: this.serializePlaylist(existing),
    };
  }

  async deletePlaylist(id: string): Promise<any> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid playlist ID.');
    }

    const deleted = await this.playlistModel.findOneAndDelete({
      _id: new Types.ObjectId(id),
      isSystemMarker: { $ne: true },
    });

    if (!deleted) {
      throw new NotFoundException('Playlist not found.');
    }

    return {
      ok: true,
      message: 'Playlist deleted successfully.',
      id,
    };
  }
}