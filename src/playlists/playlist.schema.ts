import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type SubjectPlaylistDocument = SubjectPlaylist & Document;

@Schema({ timestamps: true })
export class SubjectPlaylist {
  @Prop({ type: String, required: true, trim: true })
  className: string;

  @Prop({ type: String, required: true, trim: true })
  subjectName: string;

  @Prop({ type: Types.ObjectId, ref: 'Book', default: null })
  bookId?: Types.ObjectId | null;

  @Prop({ type: String, required: true, trim: true })
  bookName: string;

  @Prop({
    type: String,
    enum: ['complete_playlist', 'chapter_wise', 'uploaded_video'],
    default: 'complete_playlist',
  })
  linkType?: string;

  @Prop({ type: String, default: '' })
  chapterId?: string;

  @Prop({ type: Number, default: null })
  chapterNumber?: any;

  @Prop({ type: String, default: '', trim: true })
  chapterName?: string;

  @Prop({ type: String, default: '', trim: true })
  topic?: string;

  @Prop({ type: String, default: '', trim: true })
  description?: string;

  @Prop({ type: String, default: '', trim: true })
  lectureTitle?: string;

  @Prop({ type: String, default: '', trim: true })
  playlistTitle?: string;

  @Prop({ type: String, default: '', trim: true })
  youtubeUrl?: string;

  @Prop({ type: String, default: '', trim: true })
  playlistUrl?: string;

  @Prop({ type: String, default: '', trim: true })
  playlistId?: string;

  @Prop({ type: String, default: '', trim: true })
  videoUrl?: string;

  @Prop({ type: String, default: '', trim: true })
  fileName?: string;

  @Prop({ type: String, default: '', trim: true })
  cloudinaryPublicId?: string;

  @Prop({ type: String, required: true, unique: true })
  uniqueKey: string;

  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  @Prop({ type: Boolean, default: false })
  isSystemMarker?: boolean;
}

export const SubjectPlaylistSchema =
  SchemaFactory.createForClass(SubjectPlaylist);

SubjectPlaylistSchema.index({ className: 1, subjectName: 1 });
SubjectPlaylistSchema.index({ bookId: 1, chapterId: 1 });