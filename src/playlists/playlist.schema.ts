import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ timestamps: true })
export class YoutubePlaylist {
  @Prop({ type: String, default: '' })
  classId: string;

  @Prop({ type: String, required: true, trim: true })
  className: string;

  @Prop({ type: String, default: '' })
  subjectId: string;

  @Prop({ type: String, required: true, trim: true })
  subjectName: string;

  @Prop({ type: String, default: '' })
  bookId: string;

  @Prop({ type: String, required: true, trim: true })
  bookName: string;

  @Prop({ type: String, default: null })
  chapterId: any;

  @Prop({ type: Number, default: null })
  chapterNumber: any;

  @Prop({ type: String, default: null, trim: true })
  chapterName: any;

  @Prop({
    type: String,
    enum: ['complete_playlist', 'chapter_wise'],
    default: 'complete_playlist',
  })
  linkType: any;

  @Prop({ type: String, default: '', trim: true })
  lectureTitle: string;

  @Prop({ type: String, default: '', trim: true })
  title: string;

  @Prop({ type: String, default: '', trim: true })
  youtubeUrl: string;

  @Prop({ type: String, default: '', trim: true })
  playlistUrl: string;

  @Prop({ type: Boolean, default: true })
  isPublished: boolean;

  @Prop({ type: Boolean, default: false })
  isSystemMarker: boolean;
}

export type YoutubePlaylistDocument = HydratedDocument<YoutubePlaylist>;
export const YoutubePlaylistSchema =
  SchemaFactory.createForClass(YoutubePlaylist);