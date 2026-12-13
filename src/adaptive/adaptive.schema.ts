import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

@Schema({ timestamps: true })
export class StudentChapterProfile {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  className: string;

  @Prop({ type: String, required: true, trim: true })
  subject: string;

  @Prop({ type: String, required: true, trim: true })
  chapter: string;

  @Prop({ type: Number, default: 0 })
  chapterNumber: number;

  @Prop({ type: String, required: true, unique: true })
  uniqueKey: string;

  @Prop({ type: Number, default: 0 })
  attemptsCount: number;

  @Prop({ type: Number, default: 0 })
  firstAttemptScore: number;

  @Prop({ type: Number, default: 0 })
  previousScore: number;

  @Prop({ type: Number, default: 0 })
  latestScore: number;

  @Prop({ type: Number, default: 0 })
  bestScore: number;

  @Prop({ type: Number, default: 0 })
  averageScore: number;

  @Prop({ type: Number, default: 0 })
  scoreDelta: number;

  @Prop({ type: Number, default: 0 })
  consecutiveHighScores: number;

  @Prop({ type: String, default: 'FIRST_ATTEMPT' })
  trend: string;

  @Prop({ type: String, default: 'Needs Significant Improvement' })
  masteryLevel: string;

  @Prop({ type: Number, default: 0 })
  masteryScore: number;

  @Prop({ type: String, default: '' })
  masteryNote: string;

  @Prop({ type: String, default: 'MEDIUM' })
  recommendedDifficulty: string;

  @Prop({ type: [Object], default: [] })
  skillStats: Record<string, any>[];

  @Prop({ type: [Object], default: [] })
  topicStats: Record<string, any>[];

  @Prop({ type: [String], default: [] })
  improvedConcepts: string[];

  @Prop({ type: [String], default: [] })
  stillWeakTopics: string[];

  @Prop({ type: [Object], default: [] })
  attemptHistory: Record<string, any>[];

  @Prop({ type: Boolean, default: false })
  readyForNextChapter: boolean;

  @Prop({ type: Object, default: null })
  nextChapterRecommendation: Record<string, any> | null;

  @Prop({ type: [Object], default: [] })
  studyRoadmap: Record<string, any>[];

  @Prop({ type: String, default: '' })
  aiTutorSummary: string;

  @Prop({ type: [String], default: [] })
  askedQuestionStems: string[];

  @Prop({ type: Date, default: Date.now })
  lastAttemptAt: Date;
}

export type StudentChapterProfileDocument =
  HydratedDocument<StudentChapterProfile>;
export const StudentChapterProfileSchema = SchemaFactory.createForClass(
  StudentChapterProfile,
);

StudentChapterProfileSchema.index({ userId: 1, className: 1, subject: 1 });