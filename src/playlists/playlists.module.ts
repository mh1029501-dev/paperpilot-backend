import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  YoutubePlaylist,
  YoutubePlaylistSchema,
} from './playlist.schema';
import { PlaylistsService } from './playlists.service';
import { PlaylistsController } from './playlists.controller';
import {
  Book,
  BookSchema,
  Chapter,
  ChapterSchema,
  ClassLevel,
  ClassLevelSchema,
  Subject,
  SubjectSchema,
} from '../schemas/schemas';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: YoutubePlaylist.name, schema: YoutubePlaylistSchema },
      { name: ClassLevel.name, schema: ClassLevelSchema },
      { name: Subject.name, schema: SubjectSchema },
      { name: Book.name, schema: BookSchema },
      { name: Chapter.name, schema: ChapterSchema },
    ]),
  ],
  controllers: [PlaylistsController],
  providers: [PlaylistsService],
  exports: [PlaylistsService],
})
export class PlaylistsModule {}