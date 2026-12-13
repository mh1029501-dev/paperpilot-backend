import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type SubjectPlaylistDocument = SubjectPlaylist & Document;

@Schema({ timestamps: true })
export class SubjectPlaylist {
  @Prop({ required: true, trim: true })
  className: string;

  @Prop({ required: true, trim: true })
  subjectName: string;

  @Prop({ type: Types.ObjectId, ref: 'Book', default: null })
  bookId?: Types.ObjectId | null;

  @Prop({ required: true, trim: true })
  bookName: string;

  @Prop({ required: true, trim: true })
  playlistTitle: string;

  @Prop({ required: true, trim: true })
  playlistUrl: string;

  @Prop({ required: true, trim: true })
  playlistId: string;

  @Prop({ required: true, unique: true })
  uniqueKey: string;

  @Prop({ default: true })
  isActive: boolean;

  @Prop({ default: false })
  isSystemMarker?: boolean;
}

export const SubjectPlaylistSchema =
  SchemaFactory.createForClass(SubjectPlaylist);

SubjectPlaylistSchema.index({ className: 1, subjectName: 1 });