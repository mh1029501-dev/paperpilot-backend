import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

@Schema({ timestamps: true })
export class TextbookChunk {
    @Prop({ type: Types.ObjectId, ref: 'Book', required: true, index: true })
    bookId: Types.ObjectId;

    @Prop({ type: Types.ObjectId, ref: 'Chapter', required: true, index: true })
    chapterId: Types.ObjectId;

    @Prop({ type: Number, default: 1 })
    chapterNumber: number;

    @Prop({ type: String, default: '' })
    chapterTitle: string;

    @Prop({ type: String, default: '' })
    topicName: string;

    @Prop({
        type: String,
        enum: [
            'TOPIC',
            'DEFINITION',
            'FORMULA',
            'EXAMPLE',
            'DIAGRAM',
            'SUMMARY',
            'PAGE_TEXT',
            'EXERCISE',
        ],
        default: 'TOPIC',
        index: true,
    })
    chunkType: string;

    @Prop({ type: String, required: true })
    text: string;

    @Prop({ type: Number, default: 1 })
    pdfPage: number;

    @Prop({ type: Number, default: null })
    printedPage: number | null;

    @Prop({ type: [Number], default: [] })
    embedding: number[];

    @Prop({ type: Number, default: 0 })
    orderIndex: number;
}

export type TextbookChunkDocument = HydratedDocument<TextbookChunk>;
export const TextbookChunkSchema = SchemaFactory.createForClass(TextbookChunk);
TextbookChunkSchema.index({ bookId: 1, chapterId: 1, chunkType: 1 });
TextbookChunkSchema.index({ bookId: 1, pdfPage: 1 });

@Schema({ timestamps: true })
export class TextbookExercise {
    @Prop({ type: Types.ObjectId, ref: 'Book', required: true, index: true })
    bookId: Types.ObjectId;

    @Prop({ type: Types.ObjectId, ref: 'Chapter', required: true, index: true })
    chapterId: Types.ObjectId;

    @Prop({ type: Number, default: 1 })
    chapterNumber: number;

    @Prop({ type: String, default: '' })
    chapterTitle: string;

    @Prop({ type: String, default: '' })
    questionNumber: string;

    @Prop({
        type: String,
        enum: ['MCQ', 'SHORT', 'LONG', 'NUMERICAL', 'PRACTICAL'],
        default: 'SHORT',
        index: true,
    })
    category: string;

    @Prop({ type: String, required: true })
    questionText: string;

    @Prop({ type: [String], default: [] })
    options: string[];

    @Prop({ type: String, default: '' })
    topic: string;

    @Prop({ type: Number, default: 1 })
    pdfPage: number;

    @Prop({ type: Number, default: null })
    printedPage: number | null;

    @Prop({ type: Number, default: 0 })
    orderIndex: number;

    @Prop({ type: Object, default: null })
    cachedSolution: Record<string, any> | null;
}

export type TextbookExerciseDocument = HydratedDocument<TextbookExercise>;
export const TextbookExerciseSchema =
    SchemaFactory.createForClass(TextbookExercise);
TextbookExerciseSchema.index({
    bookId: 1,
    chapterId: 1,
    category: 1,
    orderIndex: 1,
});

@Schema({ timestamps: true })
export class StudyTutorMessage {
    @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
    userId: Types.ObjectId;

    @Prop({ type: String, required: true, index: true })
    sessionId: string;

    @Prop({ type: String, default: 'AI Study Session' })
    sessionTitle: string;

    @Prop({ type: Types.ObjectId, ref: 'Book', default: null, index: true })
    bookId: Types.ObjectId | null;

    @Prop({ type: Types.ObjectId, ref: 'Chapter', default: null, index: true })
    chapterId: Types.ObjectId | null;

    @Prop({ type: String, default: '' })
    className: string;

    @Prop({ type: String, default: '' })
    boardName: string;

    @Prop({ type: String, default: '' })
    subjectName: string;

    @Prop({ type: String, default: '' })
    bookTitle: string;

    @Prop({ type: Number, default: null })
    chapterNumber: number | null;

    @Prop({ type: String, default: '' })
    chapterTitle: string;

    @Prop({ type: String, default: '' })
    topic: string;

    @Prop({
        type: String,
        enum: ['TUTOR', 'EXERCISE'],
        default: 'TUTOR',
    })
    mode: string;

    @Prop({
        type: String,
        enum: ['user', 'assistant'],
        required: true,
    })
    role: string;

    @Prop({ type: String, required: true })
    content: string;

    @Prop({ type: [Object], default: [] })
    sourceCitations: Record<string, any>[];

    @Prop({ type: [Object], default: [] })
    recommendedLectures: Record<string, any>[];

    @Prop({ type: Object, default: null })
    structuredSolution: Record<string, any> | null;
}

export type StudyTutorMessageDocument = HydratedDocument<StudyTutorMessage>;
export const StudyTutorMessageSchema =
    SchemaFactory.createForClass(StudyTutorMessage);
StudyTutorMessageSchema.index({ userId: 1, sessionId: 1, createdAt: 1 });