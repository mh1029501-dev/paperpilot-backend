import {
    BadRequestException,
    Injectable,
    Logger,
    NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { GeminiService } from '../ai/gemini.service';
import {
    Book,
    BookDocument,
    Chapter,
    ChapterDocument,
} from '../schemas/schemas';
import {
    StudyTutorMessage,
    StudyTutorMessageDocument,
    TextbookChunk,
    TextbookChunkDocument,
    TextbookExercise,
    TextbookExerciseDocument,
} from './study-assistant.schema';
import { TextbookSyncService } from './textbook-sync.service';

export type ExerciseSolveMode =
    | 'COMPLETE_EXERCISE'
    | 'MCQ'
    | 'SHORT'
    | 'LONG'
    | 'NUMERICAL'
    | 'SPECIFIC';

@Injectable()
export class StudyAssistantService {
    private readonly logger = new Logger(StudyAssistantService.name);

    constructor(
        private readonly gemini: GeminiService,
        private readonly syncService: TextbookSyncService,
        @InjectModel(Book.name) private bookModel: Model<BookDocument>,
        @InjectModel(Chapter.name) private chapterModel: Model<ChapterDocument>,
        @InjectModel(TextbookChunk.name)
        private chunkModel: Model<TextbookChunkDocument>,
        @InjectModel(TextbookExercise.name)
        private exerciseModel: Model<TextbookExerciseDocument>,
        @InjectModel(StudyTutorMessage.name)
        private messageModel: Model<StudyTutorMessageDocument>,
    ) { }

    private async resolveContext(bookId: string, chapterId: string) {
        const bId = this.syncService.toObjectId(bookId, 'book');
        const cId = this.syncService.toObjectId(chapterId, 'chapter');

        const [book, chapter] = await Promise.all([
            this.bookModel
                .findById(bId)
                .populate('classId', 'name')
                .populate('subjectId', 'name')
                .populate('boardId', 'name shortName')
                .lean(),
            this.chapterModel.findById(cId).lean(),
        ]);

        if (!book) throw new NotFoundException('Uploaded textbook not found.');
        if (!chapter) throw new NotFoundException('Selected chapter not found.');

        // Strict book isolation: ensure chapter belongs to this uploaded book
        if (chapter.bookId && String(chapter.bookId) !== String(bId)) {
            throw new BadRequestException(
                'Selected chapter does not belong to the selected textbook.',
            );
        }

        const b: any = book;
        const ch: any = chapter;
        const bounds = this.syncService.resolveChapterBounds(ch, b);

        return {
            book: b,
            chapter: ch,
            bookId: bId,
            chapterId: cId,
            className: this.syncService.normalizeClassName(
                b.classId?.name || 'Class 9',
            ),
            subjectName: b.subjectId?.name || 'Subject',
            boardName: b.boardId?.shortName || b.boardId?.name || '',
            bounds,
        };
    }

    // =========================================================================
    // 1. CONVERSATION SESSIONS (MONGODB PERSISTED)
    // =========================================================================
    async getSessions(userId: string) {
        const uId = this.syncService.toObjectId(userId, 'user');
        const docs = await this.messageModel
            .find({ userId: uId })
            .sort({ createdAt: 1 })
            .lean();

        const sessionMap = new Map<string, any>();
        for (const d of docs as any[]) {
            const sId = d.sessionId;
            const msgDate = d.createdAt || Date.now();
            if (!sessionMap.has(sId)) {
                sessionMap.set(sId, {
                    id: sId,
                    title: d.sessionTitle || `${d.className} ${d.subjectName}`,
                    bookId: d.bookId ? d.bookId.toString() : '',
                    chapterId: d.chapterId ? d.chapterId.toString() : '',
                    className: d.className || '',
                    boardName: d.boardName || '',
                    subjectName: d.subjectName || '',
                    bookTitle: d.bookTitle || '',
                    chapterNumber: d.chapterNumber ?? null,
                    chapterTitle: d.chapterTitle || '',
                    topic: d.topic || '',
                    updatedAt: msgDate,
                    messages: [],
                });
            }
            const sess = sessionMap.get(sId);
            sess.updatedAt = msgDate;
            sess.messages.push({
                id: d._id.toString(),
                role: d.role,
                mode: d.mode || 'TUTOR',
                content: d.content,
                sourceCitations: d.sourceCitations || [],
                recommendedLectures: d.recommendedLectures || [],
                structuredSolution: d.structuredSolution || null,
                time: new Date(msgDate).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                }),
            });
        }

        return Array.from(sessionMap.values()).sort(
            (a, b) =>
                new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        );
    }

    async deleteSession(userId: string, sessionId: string) {
        const uId = this.syncService.toObjectId(userId, 'user');
        await this.messageModel.deleteMany({ userId: uId, sessionId });
        return { ok: true, message: 'Study session deleted.' };
    }

    // =========================================================================
    // 2. AI TEXTBOOK TUTOR — ASK ANYTHING (RAG + MULTIMODAL PDF + CITATIONS)
    // =========================================================================
    async askTextbookTutor(
        userId: string,
        dto: {
            sessionId?: string;
            sessionTitle?: string;
            bookId: string;
            chapterId: string;
            topic?: string;
            message: string;
            languagePreference?: 'AUTO' | 'ENGLISH' | 'SIMPLE_ENGLISH' | 'ROMAN_URDU';
        },
    ) {
        const uId = this.syncService.toObjectId(userId, 'user');
        const message = String(dto?.message || '').trim();
        if (!message) {
            throw new BadRequestException('Please type a question for the AI Tutor.');
        }

        const ctx = await this.resolveContext(dto.bookId, dto.chapterId);
        const sessionId = dto.sessionId?.trim() || `study-${Date.now()}`;
        const topic = String(dto.topic || '').trim();
        const langPref = dto.languagePreference || 'AUTO';

        // Ensure chapter is deep-indexed at least once (non-blocking fallback to direct PDF slice)
        const existingChunksCount = await this.chunkModel.countDocuments({
            bookId: ctx.bookId,
            chapterId: ctx.chapterId,
        });
        if (existingChunksCount === 0) {
            try {
                await this.syncService.syncChapterDeepIndex(
                    dto.bookId,
                    dto.chapterId,
                    false,
                );
            } catch (err: any) {
                this.logger.warn(
                    `On-demand chapter indexing fallback: ${err?.message || err}`,
                );
            }
        }

        // Retrieve top textbook chunks strictly from THIS book & chapter
        const retrievedChunks = await this.syncService.retrieveRelevantChunks({
            bookId: dto.bookId,
            chapterId: dto.chapterId,
            query: topic ? `${topic}: ${message}` : message,
            topK: 6,
        });

        // Slice exact matching PDF pages so Gemini visually reads formulas, diagrams, tables & scanned text!
        let sliceStart = ctx.bounds.startPdfPage;
        let sliceEnd = Math.min(ctx.bounds.endPdfPage, ctx.bounds.startPdfPage + 11);
        if (retrievedChunks.length > 0) {
            const chunkPages = retrievedChunks
                .map((c) => Number(c.pdfPage))
                .filter(
                    (p) => p >= ctx.bounds.startPdfPage && p <= ctx.bounds.endPdfPage,
                );
            if (chunkPages.length > 0) {
                const minP = Math.max(
                    ctx.bounds.startPdfPage,
                    Math.min(...chunkPages) - 1,
                );
                const maxP = Math.min(
                    ctx.bounds.endPdfPage,
                    Math.max(...chunkPages) + 1,
                );
                sliceStart = minP;
                sliceEnd = Math.min(maxP, minP + 11);
            }
        }

        const [pdfSlice, historyDocs, matchedLectures] = await Promise.all([
            ctx.book.pdfUrl
                ? this.syncService.slicePdfPagesBase64(
                    dto.bookId,
                    ctx.book.pdfUrl,
                    sliceStart,
                    sliceEnd,
                    12,
                )
                : Promise.resolve(null),
            this.messageModel
                .find({ userId: uId, sessionId })
                .sort({ createdAt: -1 })
                .limit(6)
                .lean(),
            this.syncService.findMatchedLectures({
                className: ctx.className,
                subjectName: ctx.subjectName,
                bookId: dto.bookId,
                chapterId: dto.chapterId,
                chapterNumber: ctx.chapter.number,
                chapterTitle: ctx.chapter.title,
                topic: topic || message,
            }),
        ]);

        const recentConversation = historyDocs
            .reverse()
            .map((m: any) => `${m.role === 'user' ? 'Student' : 'Tutor'}: ${m.content}`)
            .join('\n')
            .slice(0, 3500);

        const chunksContext = retrievedChunks
            .map(
                (c, i) =>
                    `[CHUNK ${i + 1} | PDF Page ${c.pdfPage}${c.printedPage ? ` (Book p.${c.printedPage})` : ''} | Topic: ${c.topicName}]\n${c.text}`,
            )
            .join('\n\n')
            .slice(0, 16000);

        const languageDirective =
            langPref === 'ROMAN_URDU'
                ? 'Write the explanation in clear, friendly Roman Urdu (keeping official scientific/textbook terms and formulas in English).'
                : langPref === 'SIMPLE_ENGLISH'
                    ? 'Write in very simple, beginner-friendly English suitable for Pakistani school students.'
                    : langPref === 'ENGLISH'
                        ? 'Write in clear, board-exam-ready standard English.'
                        : 'Match the student’s language naturally (if they ask in Roman Urdu, reply in clear Roman Urdu; otherwise reply in clear, easy-to-understand English).';

        const systemInstruction = `You are PaperPilot AI's Official Textbook Study Tutor for Pakistani Board Students (${ctx.className} — ${ctx.subjectName}).
Selected Textbook: "${ctx.book.title}"
Selected Chapter: Chapter ${ctx.chapter.number}: ${ctx.chapter.title} (Strict PDF Pages ${ctx.bounds.startPdfPage}–${ctx.bounds.endPdfPage}).
${pdfSlice
                ? `ATTACHED PDF: Original textbook pages ${pdfSlice.actualStart} to ${pdfSlice.actualEnd} (page 1 of attachment = original PDF page ${pdfSlice.actualStart}). Visually verify definitions, diagrams, formulas, tables, worked examples, and numericals directly from these pages!`
                : ''
            }
CRITICAL RULES:
1. Ground your answer STRICTLY in this uploaded textbook chapter (${ctx.book.title}, Chapter ${ctx.chapter.number}). NEVER mix concepts from other books or other chapters.
2. ${languageDirective}
3. Clearly structure your response with clean sections where helpful:
   - **Original Textbook Content** (exact definition / formula / fact from the book, with PDF page number)
   - **Simple Explanation** (step-by-step easy breakdown)
   - **Examples / Exam Tips** (board exam tips, solved examples, or comparison table if asked)
4. If the student asks about something that is NOT present in this chapter/textbook, honestly state: "This specific detail is not found in Chapter ${ctx.chapter.number} (${ctx.chapter.title}) of your uploaded textbook" and briefly suggest what related topic IS in this chapter (and you may offer a clearly labeled "General Concept Note" if helpful).
5. For any numerical calculation asked in chat, always show: Given Data → Required → Formula → Substitution → Calculation → Final Answer with units.
6. Return STRICT JSON only.`;

        const prompt = `STUDENT CONTEXT:
- Class: ${ctx.className}
- Subject: ${ctx.subjectName}
- Textbook: ${ctx.book.title}
- Chapter ${ctx.chapter.number}: ${ctx.chapter.title} (PDF p.${ctx.bounds.startPdfPage}–${ctx.bounds.endPdfPage})
${topic ? `- Focused Topic: ${topic}` : ''}

${recentConversation ? `--- RECENT CONVERSATION ---\n${recentConversation}\n` : ''}
${chunksContext ? `--- RETRIEVED TEXTBOOK CONTENT ---\n${chunksContext}\n` : ''}

STUDENT QUESTION:
${message}

Return STRICT JSON:
{
  "answer": "Complete, well-formatted educational response separating Original Textbook Content, Simple Explanation, and Examples/Exam Tips.",
  "foundInTextbook": true,
  "detectedTopic": "Clean topic name inside this chapter",
  "sourceCitations": [
    {
      "pdfPage": ${ctx.bounds.startPdfPage},
      "printedPage": ${ctx.bounds.printedStartPage},
      "label": "${ctx.className} → ${ctx.subjectName} → Ch ${ctx.chapter.number}: ${ctx.chapter.title} → PDF Page ${ctx.bounds.startPdfPage}",
      "excerpt": "Short 1-line reference of what appears on this page"
    }
  ]
}`;

        const aiRes = await this.gemini.generate({
            prompt,
            systemInstruction,
            inlineData: pdfSlice ? pdfSlice.inlineData : null,
            expectJson: true,
            modelRole: 'primary',
        });

        const answerText =
            typeof aiRes?.answer === 'string' && aiRes.answer.trim()
                ? aiRes.answer.trim()
                : 'I reviewed your uploaded chapter, please ask your question again with a bit more detail.';

        const rawCitations = Array.isArray(aiRes?.sourceCitations)
            ? aiRes.sourceCitations
            : [];
        const citationsMap = new Map<number, any>();
        for (const c of rawCitations) {
            const p = Number(c?.pdfPage);
            if (
                Number.isInteger(p) &&
                p >= ctx.bounds.startPdfPage &&
                p <= ctx.bounds.endPdfPage &&
                !citationsMap.has(p)
            ) {
                const printed =
                    Number(c?.printedPage) ||
                    ctx.bounds.printedStartPage + Math.max(0, p - ctx.bounds.startPdfPage);
                citationsMap.set(p, {
                    pdfPage: p,
                    printedPage: printed,
                    label: `${ctx.className} → ${ctx.subjectName} → Ch ${ctx.chapter.number} → PDF p.${p}`,
                    excerpt: String(c?.excerpt || '').trim(),
                });
            }
        }

        if (citationsMap.size === 0 && retrievedChunks.length > 0) {
            for (const rc of retrievedChunks.slice(0, 2)) {
                const p = Math.max(
                    ctx.bounds.startPdfPage,
                    Math.min(
                        ctx.bounds.endPdfPage,
                        Number(rc.pdfPage) || ctx.bounds.startPdfPage,
                    ),
                );
                if (!citationsMap.has(p)) {
                    citationsMap.set(p, {
                        pdfPage: p,
                        printedPage:
                            rc.printedPage ||
                            ctx.bounds.printedStartPage +
                            Math.max(0, p - ctx.bounds.startPdfPage),
                        label: `${ctx.className} → ${ctx.subjectName} → Ch ${ctx.chapter.number} → PDF p.${p}`,
                        excerpt: rc.topicName || ctx.chapter.title,
                    });
                }
            }
        }

        const sourceCitations = Array.from(citationsMap.values());
        const sessionTitle =
            dto.sessionTitle?.trim() ||
            `${ctx.className} ${ctx.subjectName} — Ch ${ctx.chapter.number}`;

        const baseMeta = {
            userId: uId,
            sessionId,
            sessionTitle,
            bookId: ctx.bookId,
            chapterId: ctx.chapterId,
            className: ctx.className,
            boardName: ctx.boardName,
            subjectName: ctx.subjectName,
            bookTitle: ctx.book.title,
            chapterNumber: ctx.chapter.number,
            chapterTitle: ctx.chapter.title,
            topic: String(aiRes?.detectedTopic || topic || ctx.chapter.title).trim(),
            mode: 'TUTOR',
        };

        await this.messageModel.create({
            ...baseMeta,
            role: 'user',
            content: message,
            sourceCitations: [],
            recommendedLectures: [],
        });

        const savedReply = await this.messageModel.create({
            ...baseMeta,
            role: 'assistant',
            content: answerText,
            sourceCitations,
            recommendedLectures: matchedLectures,
        });

        const savedTimestamp = (savedReply as any).createdAt || Date.now();

        return {
            ok: true,
            sessionId,
            foundInTextbook: aiRes?.foundInTextbook !== false,
            reply: {
                id: savedReply._id.toString(),
                role: 'assistant',
                mode: 'TUTOR',
                content: answerText,
                sourceCitations,
                recommendedLectures: matchedLectures,
                time: new Date(savedTimestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                }),
            },
        };
    }

    // =========================================================================
    // 3. GET EXTRACTED TEXTBOOK EXERCISES (EXACT ORIGINAL WORDING)
    // =========================================================================
    async getChapterExercises(
        bookId: string,
        chapterId: string,
        forceRefresh = false,
    ) {
        const ctx = await this.resolveContext(bookId, chapterId);

        let exercises = await this.exerciseModel
            .find({ bookId: ctx.bookId, chapterId: ctx.chapterId })
            .sort({ orderIndex: 1 })
            .lean();

        if (forceRefresh || exercises.length === 0) {
            await this.syncService.syncChapterDeepIndex(
                bookId,
                chapterId,
                forceRefresh,
            );
            exercises = await this.exerciseModel
                .find({ bookId: ctx.bookId, chapterId: ctx.chapterId })
                .sort({ orderIndex: 1 })
                .lean();
        }

        const formatted = exercises.map((ex: any) => ({
            id: ex._id.toString(),
            questionNumber: ex.questionNumber || '',
            category: ex.category || 'SHORT',
            questionText: ex.questionText,
            options: ex.options || [],
            topic: ex.topic || ctx.chapter.title,
            pdfPage: ex.pdfPage || ctx.bounds.endPdfPage,
            printedPage: ex.printedPage || null,
            hasCachedSolution: Boolean(ex.cachedSolution),
        }));

        const counts = {
            ALL: formatted.length,
            MCQ: formatted.filter((e) => e.category === 'MCQ').length,
            SHORT: formatted.filter((e) => e.category === 'SHORT').length,
            LONG: formatted.filter((e) => e.category === 'LONG').length,
            NUMERICAL: formatted.filter((e) => e.category === 'NUMERICAL').length,
            PRACTICAL: formatted.filter((e) => e.category === 'PRACTICAL').length,
        };

        const lectures = await this.syncService.findMatchedLectures({
            className: ctx.className,
            subjectName: ctx.subjectName,
            bookId,
            chapterId,
            chapterNumber: ctx.chapter.number,
            chapterTitle: ctx.chapter.title,
        });

        return {
            ok: true,
            book: {
                id: ctx.bookId.toString(),
                title: ctx.book.title,
                className: ctx.className,
                subjectName: ctx.subjectName,
            },
            chapter: {
                id: ctx.chapterId.toString(),
                number: ctx.chapter.number,
                title: ctx.chapter.title,
                startPdfPage: ctx.bounds.startPdfPage,
                endPdfPage: ctx.bounds.endPdfPage,
                printedStartPage: ctx.bounds.printedStartPage,
                printedEndPage: ctx.bounds.printedEndPage,
            },
            counts,
            exercises: formatted,
            recommendedLectures: lectures,
        };
    }

    // =========================================================================
    // 4. COMPLETE 6-MODE TEXTBOOK EXERCISE SOLVER
    // =========================================================================
    async solveChapterExercise(
        userId: string,
        dto: {
            bookId: string;
            chapterId: string;
            mode: ExerciseSolveMode;
            exerciseId?: string;
            specificQuestionText?: string;
            languagePreference?: 'ENGLISH' | 'SIMPLE_ENGLISH' | 'ROMAN_URDU';
        },
    ) {
        this.syncService.toObjectId(userId, 'user');
        const ctx = await this.resolveContext(dto.bookId, dto.chapterId);
        const mode: ExerciseSolveMode = dto.mode || 'COMPLETE_EXERCISE';
        const langPref = dto.languagePreference || 'ENGLISH';

        // Ensure exercises are extracted
        let allExercises = await this.exerciseModel
            .find({ bookId: ctx.bookId, chapterId: ctx.chapterId })
            .sort({ orderIndex: 1 })
            .lean();

        if (allExercises.length === 0) {
            await this.syncService.syncChapterDeepIndex(
                dto.bookId,
                dto.chapterId,
                false,
            );
            allExercises = await this.exerciseModel
                .find({ bookId: ctx.bookId, chapterId: ctx.chapterId })
                .sort({ orderIndex: 1 })
                .lean();
        }

        let targetExercises: any[] = [];
        let specificDoc: any = null;

        if (mode === 'SPECIFIC') {
            if (dto.exerciseId && Types.ObjectId.isValid(dto.exerciseId)) {
                specificDoc = await this.exerciseModel.findById(dto.exerciseId);
                if (specificDoc) {
                    if (specificDoc.cachedSolution && langPref === 'ENGLISH') {
                        return {
                            ok: true,
                            cached: true,
                            mode,
                            chapterTitle: ctx.chapter.title,
                            solutions: [specificDoc.cachedSolution],
                        };
                    }
                    targetExercises = [specificDoc.toObject()];
                }
            } else if (!dto.specificQuestionText?.trim()) {
                throw new BadRequestException(
                    'Please select an extracted question or enter the specific question number/text to solve.',
                );
            }
        } else if (mode === 'COMPLETE_EXERCISE') {
            targetExercises = allExercises;
        } else {
            targetExercises = allExercises.filter((e: any) => e.category === mode);
        }

        // Determine exact exercise PDF pages (last 4–8 pages of chapter or exact question pages)
        let exStart = Math.max(ctx.bounds.startPdfPage, ctx.bounds.endPdfPage - 7);
        let exEnd = ctx.bounds.endPdfPage;
        if (targetExercises.length > 0) {
            const exPages = targetExercises
                .map((e: any) => Number(e.pdfPage))
                .filter(
                    (p) => p >= ctx.bounds.startPdfPage && p <= ctx.bounds.endPdfPage,
                );
            if (exPages.length > 0) {
                exStart = Math.max(ctx.bounds.startPdfPage, Math.min(...exPages) - 1);
                exEnd = Math.min(ctx.bounds.endPdfPage, Math.max(...exPages) + 1);
            }
        }

        const [pdfSlice, chapterChunks, matchedLectures] = await Promise.all([
            ctx.book.pdfUrl
                ? this.syncService.slicePdfPagesBase64(
                    dto.bookId,
                    ctx.book.pdfUrl,
                    exStart,
                    exEnd,
                    12,
                )
                : Promise.resolve(null),
            this.chunkModel
                .find({
                    bookId: ctx.bookId,
                    chapterId: ctx.chapterId,
                    chunkType: 'TOPIC',
                })
                .sort({ orderIndex: 1 })
                .limit(10)
                .select('topicName text pdfPage')
                .lean(),
            this.syncService.findMatchedLectures({
                className: ctx.className,
                subjectName: ctx.subjectName,
                bookId: dto.bookId,
                chapterId: dto.chapterId,
                chapterNumber: ctx.chapter.number,
                chapterTitle: ctx.chapter.title,
                topic: targetExercises[0]?.topic || dto.specificQuestionText || '',
            }),
        ]);

        const chapterKnowledge = chapterChunks
            .map((c: any) => `[PDF p.${c.pdfPage}] ${c.topicName}:\n${c.text}`)
            .join('\n\n')
            .slice(0, 14000);

        const extractedQuestionsText = targetExercises
            .map(
                (ex: any, i: number) =>
                    `${i + 1}. [${ex.category}] (${ex.questionNumber || `Q${i + 1}`} | PDF p.${ex.pdfPage}): ${ex.questionText}${ex.options?.length ? `\n   Options: ${ex.options.join(' | ')}` : ''
                    }`,
            )
            .join('\n')
            .slice(0, 12000);

        const languageInstruction =
            langPref === 'ROMAN_URDU'
                ? 'Write explanations in clear Roman Urdu while keeping exact textbook question wording, formulas, SI units, and final answers accurate in English.'
                : langPref === 'SIMPLE_ENGLISH'
                    ? 'Use very simple, easy-to-memorize English for Pakistani board exam students.'
                    : 'Write clear, board-exam-ready standard English.';

        const modeInstruction =
            mode === 'NUMERICAL'
                ? 'Solve ALL Numerical Problems from this chapter exercise. For EVERY numerical, fill out givenData, required, formula, substitution, calculation, and finalAnswer (with exact SI units) accurately!'
                : mode === 'MCQ'
                    ? 'Solve ALL Multiple Choice Questions (MCQs) from this chapter exercise. Clearly give the exact correct option in finalAnswer and a textbook-grounded explanation.'
                    : mode === 'SHORT'
                        ? 'Solve ALL Short Questions from this chapter exercise with concise, high-scoring 3–5 line Pakistani board-exam answers.'
                        : mode === 'LONG'
                            ? 'Solve ALL Long / Descriptive Questions from this chapter exercise with structured headings, formulas/diagrams description, and full board-exam points.'
                            : mode === 'SPECIFIC'
                                ? `Solve ONLY this specific textbook exercise question requested by the student: "${dto.specificQuestionText || targetExercises[0]?.questionText || ''}". Locate its exact original wording in the attached PDF pages/extracted questions. If the question is unclear or does not exist in this chapter, set needsClarification: true and ask the student politely to clarify.`
                                : 'Solve the COMPLETE chapter exercise (MCQs, Short Questions, Long Questions, and Numerical Problems) systematically in order.';

        const systemInstruction = `You are PaperPilot AI's Official Pakistani Board Textbook Exercise Solver (${ctx.className} — ${ctx.subjectName}).
Textbook: "${ctx.book.title}" | Chapter ${ctx.chapter.number}: ${ctx.chapter.title} (PDF Pages ${ctx.bounds.startPdfPage}–${ctx.bounds.endPdfPage}).
${pdfSlice
                ? `ATTACHED PDF: Original textbook exercise pages ${pdfSlice.actualStart} to ${pdfSlice.actualEnd} (page 1 of attachment = original PDF page ${pdfSlice.actualStart}). Visually verify EVERY question number, value, symbol, and formula directly from the uploaded PDF!`
                : ''
            }
ABSOLUTE ACCURACY RULES:
1. NEVER alter or fabricate textbook questions! Preserve the EXACT original textbook wording in "originalQuestion".
2. Base every answer strictly on the uploaded textbook chapter content and standard scientific/mathematical accuracy.
3. For EVERY Numerical Problem (category = "NUMERICAL"), you MUST provide ALL 6 fields:
   - givenData (list/text of given values with units & conversions)
   - required (what needs to be found)
   - formula (exact textbook formula)
   - substitution (exact numbers substituted)
   - calculation (clear step-by-step arithmetic)
   - finalAnswer (exact rounded value with SI units)
4. If a scanned question is illegible or missing from this chapter, set "needsClarification": true and clearly state what is unclear instead of guessing.
5. ${languageInstruction}
6. Return STRICT JSON only.`;

        const prompt = `TASK: ${modeInstruction}

${extractedQuestionsText ? `--- EXTRACTED EXERCISE QUESTIONS FROM THIS CHAPTER ---\n${extractedQuestionsText}\n` : 'Read the exercise questions directly from the attached textbook PDF pages.'}

${chapterKnowledge ? `--- CHAPTER REFERENCE CONCEPTS & FORMULAS ---\n${chapterKnowledge}\n` : ''}

Return STRICT JSON:
{
  "summaryNote": "Brief note on how many questions were solved from Chapter ${ctx.chapter.number} exercise.",
  "solutions": [
    {
      "questionNumber": "1.1",
      "category": "MCQ | SHORT | LONG | NUMERICAL | PRACTICAL",
      "originalQuestion": "EXACT verbatim question text from the uploaded textbook",
      "options": ["Optional MCQ options if MCQ"],
      "topic": "Related chapter topic",
      "pdfPage": ${exStart},
      "printedPage": ${ctx.bounds.printedStartPage + Math.max(0, exStart - ctx.bounds.startPdfPage)},
      "needsClarification": false,
      "clarificationMessage": "",
      "givenData": "For numericals: Given values & unit conversions (empty string if not numerical)",
      "required": "For numericals: What to find (empty string if not numerical)",
      "formula": "Exact formula used (if applicable)",
      "substitution": "For numericals: Values substituted into formula",
      "calculation": "For numericals: Step-by-step calculation",
      "steps": ["Step 1...", "Step 2..."],
      "explanation": "Clear conceptual / board-exam answer or explanation",
      "finalAnswer": "Final answer (exact MCQ option / concise concluding answer / numerical answer with SI units)"
    }
  ]
}`;

        const aiRes = await this.gemini.generate({
            prompt,
            systemInstruction,
            inlineData: pdfSlice ? pdfSlice.inlineData : null,
            expectJson: true,
            modelRole: mode === 'NUMERICAL' || mode === 'LONG' ? 'reasoning' : 'primary',
        });

        const rawSolutions = Array.isArray(aiRes?.solutions) ? aiRes.solutions : [];
        const normalizedSolutions = rawSolutions.map((s: any, idx: number) => {
            const p = Number(s?.pdfPage);
            const safePage =
                Number.isInteger(p) &&
                    p >= ctx.bounds.startPdfPage &&
                    p <= ctx.bounds.endPdfPage
                    ? p
                    : exStart;
            return {
                questionNumber: String(s?.questionNumber || `Q${idx + 1}`).trim(),
                category: String(s?.category || mode).toUpperCase(),
                originalQuestion: String(s?.originalQuestion || '').trim(),
                options: Array.isArray(s?.options) ? s.options.map(String) : [],
                topic: String(s?.topic || ctx.chapter.title).trim(),
                pdfPage: safePage,
                printedPage:
                    Number(s?.printedPage) ||
                    ctx.bounds.printedStartPage +
                    Math.max(0, safePage - ctx.bounds.startPdfPage),
                needsClarification: Boolean(s?.needsClarification),
                clarificationMessage: String(s?.clarificationMessage || '').trim(),
                givenData: String(s?.givenData || '').trim(),
                required: String(s?.required || '').trim(),
                formula: String(s?.formula || '').trim(),
                substitution: String(s?.substitution || '').trim(),
                calculation: String(s?.calculation || '').trim(),
                steps: Array.isArray(s?.steps)
                    ? s.steps.map(String).filter(Boolean)
                    : [],
                explanation: String(s?.explanation || '').trim(),
                finalAnswer: String(s?.finalAnswer || '').trim(),
            };
        });

        if (
            mode === 'SPECIFIC' &&
            specificDoc &&
            langPref === 'ENGLISH' &&
            normalizedSolutions.length > 0 &&
            !normalizedSolutions[0].needsClarification
        ) {
            specificDoc.cachedSolution = normalizedSolutions[0];
            await specificDoc.save();
        }

        return {
            ok: true,
            cached: false,
            mode,
            bookTitle: ctx.book.title,
            className: ctx.className,
            subjectName: ctx.subjectName,
            chapterNumber: ctx.chapter.number,
            chapterTitle: ctx.chapter.title,
            summaryNote: String(aiRes?.summaryNote || '').trim(),
            solutions: normalizedSolutions,
            recommendedLectures: matchedLectures,
        };
    }
}