import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ timestamps: true })
export class YoutubePlaylist {
  @Prop({ default: '' })
  classId: string;

  @Prop({ required: true, trim: true })
  className: string;

  @Prop({ default: '' })
  subjectId: string;

  @Prop({ required: true, trim: true })
  subjectName: string;

  @Prop({ default: '' })
  bookId: string;

  @Prop({ required: true, trim: true })
  bookName: string;

  @Prop({ default: null })
  chapterId: string | null;

  @Prop({ default: null })
  chapterNumber: number | null;

  @Prop({ default: null, trim: true })
  chapterName: string | null;

  @Prop({
    enum: ['complete_playlist', 'chapter_wise'],
    default: 'complete_playlist',
  })
  linkType: 'complete_playlist' | 'chapter_wise';

  @Prop({ default: '', trim: true })
  lectureTitle: string;

  @Prop({ default: '', trim: true })
  title: string;

  @Prop({ default: '', trim: true })
  youtubeUrl: string;

  @Prop({ default: '', trim: true })
  playlistUrl: string;

  @Prop({ default: true })
  isPublished: boolean;

  @Prop({ default: false })
  isSystemMarker: boolean;
}

export type YoutubePlaylistDocument = HydratedDocument<YoutubePlaylist>;
export const YoutubePlaylistSchema =
  SchemaFactory.createForClass(YoutubePlaylist);