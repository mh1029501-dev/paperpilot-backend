import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtModule } from '@nestjs/jwt';
import { SchemasModule } from './schemas/schemas.module';
import { AiModule } from './ai/ai.module';
import { AuthModule } from './auth/auth.module';
import { UploadModule } from './upload/upload.module';
import { ProfileModule } from './profile/profile.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { LecturesModule } from './lectures/lectures.module';
import { AdminModule } from './admin/admin.module';
import { FeaturesModule } from './features/features.module';
import { BooksModule } from './books/books.module';
import { PlaylistsModule } from './playlists/playlists.module';
import { AdaptiveModule } from './adaptive/adaptive.module';
import { TextbookQuizModule } from './textbook-quiz/textbook-quiz.module';
import { StudyAssistantModule } from './study-assistant/study-assistant.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.get<string>('MONGODB_URI'),
      }),
    }),
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_SECRET'),
        signOptions: { expiresIn: '7d' },
      }),
    }),
    SchemasModule,
    AiModule,
    AuthModule,
    UploadModule,
    ProfileModule,
    DashboardModule,
    LecturesModule,
    AdminModule,
    FeaturesModule,
    BooksModule,
    PlaylistsModule,
    AdaptiveModule,
    TextbookQuizModule,
    StudyAssistantModule,
  ],
  controllers: [HealthController],
})
export class AppModule { }