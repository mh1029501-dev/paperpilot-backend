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

export type TutorLanguagePref =
    | 'AUTO'
    | 'ENGLISH'
    | 'SIMPLE_ENGLISH'
    | 'URDU'
    | 'ROMAN_URDU';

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

    private cleanMathFormatting(raw: string): string {
        return String(raw || '')
            .replace(/\$\$/g, '')
            .replace(/\\text\{([^}]*)\}/g, '$1')
            .replace(/\\mathrm\{([^}]*)\}/g, '$1')
            .replace(/\\mathbf\{([^}]*)\}/g, '$1')
            .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1 / $2)')
            .replace(/\\times/g, '×')
            .replace(/\\div/g, '÷')
            .replace(/\\pm/g, '±')
            .replace(/\\approx/g, '≈')
            .replace(/\\leq/g, '≤')
            .replace(/\\geq/g, '≥')
            .replace(/\\neq/g, '≠')
            .replace(/\\rightarrow/g, '→')
            .replace(/\\cdot/g, '·')
            .replace(/\\degree|\^\\circ/g, '°')
            .replace(/\$([^$\n]{1,120})\$/g, '$1')
            .replace(/[ \t]+\n/g, '\n')
            .trim();
    }

    private detectConversationalIntent(
        rawMessage: string,
        hasHistory: boolean,
    ): {
        isFastConversational: boolean;
        isSmallTalk: boolean;
        requestedLanguage: TutorLanguagePref | null;
        intentTag:
        | 'SMALL_TALK'
        | 'LANGUAGE_SWITCH'
        | 'FOLLOW_UP'
        | 'TEXTBOOK_QUERY';
    } {
        const msg = String(rawMessage || '').trim();
        const low = msg.toLowerCase();

        const smallTalkRegex =
            /^(?:hi+|hello+|hey+|salam|assalam[\s-]*o?[\s-]*alaikum|aoa|thanks?|thank\s*you|thx|shukriya|jazak\s*allah|ok+|okk+|okay|good|great|nice|awesome|got\s*it|samajh\s*aa\s*gaya|theek\s*hai|bye|allah\s*hafiz)[\s!.?]*$/i;
        if (smallTalkRegex.test(low)) {
            return {
                isFastConversational: true,
                isSmallTalk: true,
                requestedLanguage: null,
                intentTag: 'SMALL_TALK',
            };
        }

        const asksRomanUrdu =
            /\broman\s*urdu\b/i.test(low) ||
            /\bhindi\s*english\b/i.test(low) ||
            /\bminglish\b/i.test(low);
        const asksUrduScript =
            !asksRomanUrdu &&
            (/\b(?:in\s+urdu|urdu\s+(?:mein|main|mai|me)|urdu\s+language|translate\s+(?:to|into)\s+urdu|urdu\s+mein\s+samjh|urdu\s+mai\s+samj)/i.test(
                low,
            ) ||
                /اردو/.test(msg));
        const asksSimpleEnglish =
            /\b(?:simple\s+english|easy\s+english|in\s+english|english\s+(?:mein|main|mai)|easier\s+words|simpler\s+words)\b/i.test(
                low,
            );

        const requestedLanguage: TutorLanguagePref | null = asksRomanUrdu
            ? 'ROMAN_URDU'
            : asksUrduScript
                ? 'URDU'
                : asksSimpleEnglish
                    ? 'SIMPLE_ENGLISH'
                    : null;

        const refersToPrevious =
            hasHistory &&
            (msg.length <= 95 &&
                /\b(?:is\s+topic|this\s+topic|is\s+ko|isko|ise|isay|this|it|above|previous|same|dobara|phir\s+se|again|more|aur\s+batao|explain\s+more|detail|make\s+it\s+easier|simpler|easier|example|misal|real[\s-]*life|summarize|summary|khulasa|short\s+note|ask\s+me|quiz\s+me|practice\s+question|test\s+me|urdu|roman\s*urdu|english)\b/i.test(
                    low,
                ));

        if (requestedLanguage && refersToPrevious) {
            return {
                isFastConversational: true,
                isSmallTalk: false,
                requestedLanguage,
                intentTag: 'LANGUAGE_SWITCH',
            };
        }

        if (refersToPrevious) {
            return {
                isFastConversational: true,
                isSmallTalk: false,
                requestedLanguage,
                intentTag: 'FOLLOW_UP',
            };
        }

        return {
            isFastConversational: false,
            isSmallTalk: false,
            requestedLanguage,
            intentTag: 'TEXTBOOK_QUERY',
        };
    }

    private buildLanguageDirective(
        effectiveLang: TutorLanguagePref,
        rawMessage: string,
    ): string {
        if (effectiveLang === 'URDU') {
            return 'Write your explanation clearly in natural, proper URDU SCRIPT (اردو), keeping scientific/technical textbook terms in English where helpful (for example: Vernier Calipers / ورنئیر کیلیپرز) so Pakistani board students understand easily.';
        }
        if (effectiveLang === 'ROMAN_URDU') {
            return 'Write your explanation in friendly, natural Roman Urdu (Urdu written in English letters, e.g., "Yeh concept bohat asaan hai..."), keeping official textbook definitions, formulas, and technical terms accurate in English.';
        }
        if (effectiveLang === 'SIMPLE_ENGLISH') {
            return 'Write in very simple, beginner-friendly English with short clear sentences suitable for Pakistani school students.';
        }
        if (effectiveLang === 'ENGLISH') {
            return 'Write in clear, well-structured, Pakistani board-exam-ready standard English.';
        }

        if (/[\u0600-\u06FF]/.test(rawMessage)) {
            return 'The student wrote in Urdu script — reply naturally in clear Urdu script (اردو).';
        }
        if (
            /\b(?:kya|hai|hain|mein|main|mai|samjhao|samjao|samjaoo|batao|bataen|kaise|kyun|shukriya|asaan|misal|mukhtasar|kardo|karo)\b/i.test(
                rawMessage,
            )
        ) {
            return 'The student wrote in Roman Urdu — reply naturally in clear, friendly Roman Urdu (keeping official textbook terms and formulas in English).';
        }
        return 'Match the student’s language naturally: reply in clear, friendly, easy-to-understand English (or Urdu / Roman Urdu if requested).';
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
    // 2. CHATGPT-LIKE CONVERSATIONAL AI TEXTBOOK TUTOR (FAST, ZERO TIMEOUTS!)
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
            languagePreference?: TutorLanguagePref;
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
        const explicitLang: TutorLanguagePref = dto.languagePreference || 'AUTO';

        // 1. Load up to 14 recent messages from this conversation session FIRST
        const historyDocs = await this.messageModel
            .find({ userId: uId, sessionId })
            .sort({ createdAt: -1 })
            .limit(14)
            .lean();

        const orderedHistory = [...historyDocs].reverse();
        const hasHistory = orderedHistory.length > 0;

        // 2. Detect natural conversational follow-ups, greetings, or language switches
        const intent = this.detectConversationalIntent(message, hasHistory);
        const effectiveLang: TutorLanguagePref =
            intent.requestedLanguage || explicitLang;

        const recentConversation = orderedHistory
            .map((m: any) => {
                const who = m.role === 'user' ? 'Student' : 'Tutor';
                const snippet = String(m.content || '').slice(0, 1400);
                return `${who}: ${snippet}`;
            })
            .join('\n\n')
            .slice(0, 9500);

        // 3. Retrieve textbook chunks + stored chapter text (NEVER run slow syncChapterDeepIndex in live chat!)
        let retrievedChunks: any[] = [];
        let storedPageText = '';
        let pdfSlice: any = null;
        let matchedLectures: any[] = [];

        if (!intent.isSmallTalk) {
            try {
                retrievedChunks = await this.syncService.retrieveRelevantChunks({
                    bookId: dto.bookId,
                    chapterId: dto.chapterId,
                    query: topic ? `${topic}: ${message}` : message,
                    topK: 6,
                });
            } catch (err: any) {
                this.logger.warn(
                    `retrieveRelevantChunks fallback: ${err?.message || err}`,
                );
            }

            if (retrievedChunks.length === 0) {
                storedPageText = await this.syncService.getChapterPageTexts(
                    dto.bookId,
                    ctx.bounds.startPdfPage,
                    ctx.bounds.endPdfPage,
                    12000,
                );
                if (!storedPageText && ctx.chapter.rawText) {
                    storedPageText = String(ctx.chapter.rawText).slice(0, 12000);
                }
            }

            // Only slice PDF visually for real textbook questions (skip on fast conversational follow-ups / translations!)
            const shouldAttachPdfSlice =
                !intent.isFastConversational &&
                Boolean(ctx.book.pdfUrl) &&
                (retrievedChunks.length === 0 ||
                    /\b(?:diagram|figure|table|formula|equation|numerical|example|solve|page|exercise|graph|circuit|chart|image)\b/i.test(
                        message,
                    ));

            let sliceStart = ctx.bounds.startPdfPage;
            let sliceEnd = Math.min(ctx.bounds.endPdfPage, ctx.bounds.startPdfPage + 5);
            if (retrievedChunks.length > 0) {
                const chunkPages = retrievedChunks
                    .map((c) => Number(c.pdfPage))
                    .filter(
                        (p) => p >= ctx.bounds.startPdfPage && p <= ctx.bounds.endPdfPage,
                    );
                if (chunkPages.length > 0) {
                    const minP = Math.max(
                        ctx.bounds.startPdfPage,
                        Math.min(...chunkPages),
                    );
                    const maxP = Math.min(
                        ctx.bounds.endPdfPage,
                        Math.max(...chunkPages),
                    );
                    sliceStart = minP;
                    sliceEnd = Math.min(maxP, minP + 5);
                }
            }

            const [sliceRes, lecturesRes] = await Promise.all([
                shouldAttachPdfSlice
                    ? this.syncService
                        .slicePdfPagesBase64(
                            dto.bookId,
                            ctx.book.pdfUrl,
                            sliceStart,
                            sliceEnd,
                            6,
                        )
                        .catch(() => null)
                    : Promise.resolve(null),
                this.syncService
                    .findMatchedLectures({
                        className: ctx.className,
                        subjectName: ctx.subjectName,
                        bookId: dto.bookId,
                        chapterId: dto.chapterId,
                        chapterNumber: ctx.chapter.number,
                        chapterTitle: ctx.chapter.title,
                        topic: topic || message,
                    })
                    .catch(() => []),
            ]);

            pdfSlice = sliceRes;
            matchedLectures = lecturesRes;
        }

        const chunksContext =
            retrievedChunks.length > 0
                ? retrievedChunks
                    .map(
                        (c, i) =>
                            `[CHUNK ${i + 1} | PDF Page ${c.pdfPage}${c.printedPage ? ` (Book p.${c.printedPage})` : ''} | Topic: ${c.topicName}]\n${c.text}`,
                    )
                    .join('\n\n')
                    .slice(0, 14000)
                : storedPageText;

        const languageDirective = this.buildLanguageDirective(
            effectiveLang,
            message,
        );

        const chapterTopicsList = Array.isArray(ctx.chapter.topics)
            ? ctx.chapter.topics.slice(0, 20).join(', ')
            : '';

        const conversationalBehaviorDirective =
            intent.intentTag === 'SMALL_TALK'
                ? 'The student sent a friendly greeting, thank-you, or acknowledgement. Reply warmly, briefly, and naturally like ChatGPT (2–3 friendly sentences), and ask how you can help next with this chapter. Do NOT dump a textbook lecture or fake citations.'
                : intent.intentTag === 'LANGUAGE_SWITCH'
                    ? 'The student is asking you to re-explain or translate the PREVIOUS explanation from the conversation into another language (Urdu / Roman Urdu / Simple English). Immediately re-explain the exact previous topic clearly in the requested language WITHOUT asking the student to repeat their question!'
                    : intent.intentTag === 'FOLLOW_UP'
                        ? 'The student is asking a natural follow-up to the ongoing conversation (e.g., simplify, give an example, explain more, summarize, or ask practice questions). Continue smoothly from the previous messages without repeating everything unnecessarily.'
                        : 'Give a clear, friendly, ChatGPT-quality educational explanation grounded strictly in the selected textbook chapter.';

        const systemInstruction = `You are PaperPilot AI's Conversational Study Tutor — designed to feel as natural, intelligent, warm, and helpful as ChatGPT while staying grounded in the student's uploaded Pakistani Board textbook.

ACTIVE STUDY CONTEXT:
- Class: ${ctx.className}
- Subject: ${ctx.subjectName}
- Uploaded Textbook: "${ctx.book.title}"
- Active Chapter: Chapter ${ctx.chapter.number}: ${ctx.chapter.title} (PDF Pages ${ctx.bounds.startPdfPage}–${ctx.bounds.endPdfPage})
${chapterTopicsList ? `- Chapter Topics: ${chapterTopicsList}` : ''}
${pdfSlice
                ? `ATTACHED PDF: Original textbook pages ${pdfSlice.actualStart} to ${pdfSlice.actualEnd} (page 1 of attachment = original PDF page ${pdfSlice.actualStart}).`
                : ''
            }

CORE RULES:
1. ${conversationalBehaviorDirective}
2. LANGUAGE RULE: ${languageDirective}
3. CONVERSATION MEMORY: Always remember the ongoing chat above. If the student says "Urdu mein samjhao", "Roman Urdu mein batao", "example do", "make it easier", "summarize", or "ask me questions", directly apply it to the topic just discussed!
4. STRICT BOOK ISOLATION: For textbook questions, stay grounded in "${ctx.book.title}" Chapter ${ctx.chapter.number} (${ctx.chapter.title}). Never mix another subject or class textbook unless the student is explicitly referring back to the immediately preceding message in the same chat.
5. CLEAN FORMATTING (CRITICAL):
   - NEVER use raw LaTeX delimiters like $$...$$, $...$, \\text{}, \\frac{}, or \\times!
   - Write all equations cleanly in readable plain text using Unicode math symbols (×, ÷, ±, °, ², ³, →, ≈), e.g.: Reading = 4.3 cm + (0.01 cm × 4) = 4.34 cm.
   - Use clean headings, bullet points, bold key terms, and easy real-life examples.
6. HELPFUL FOLLOW-UP: After a full explanation (not on a simple "thanks/bye"), end with 1 short, natural follow-up line offering a next step (e.g., offering an Urdu/Roman Urdu version, a real-life example, or 2–3 quick practice questions).
7. Return STRICT JSON only.`;

        const prompt = `${recentConversation ? `--- CONVERSATION HISTORY (OLDEST TO NEWEST) ---\n${recentConversation}\n--- END HISTORY ---\n\n` : ''}${chunksContext
                ? `--- UPLOADED TEXTBOOK CONTENT (Chapter ${ctx.chapter.number}: ${ctx.chapter.title}) ---\n${chunksContext}\n--- END TEXTBOOK CONTENT ---\n\n`
                : ''
            }${topic ? `Focused Topic Selected by Student: ${topic}\n` : ''}STUDENT MESSAGE:
${message}

Return STRICT JSON:
{
  "answer": "Natural, well-formatted ChatGPT-style response with zero raw LaTeX delimiters",
  "foundInTextbook": true,
  "detectedTopic": "Clean topic name",
  "sourceCitations": [
    {
      "pdfPage": ${ctx.bounds.startPdfPage},
      "printedPage": ${ctx.bounds.printedStartPage},
      "label": "${ctx.className} → ${ctx.subjectName} → Ch ${ctx.chapter.number} → PDF p.${ctx.bounds.startPdfPage}",
      "excerpt": "Short 1-line note"
    }
  ]
}`;

        let aiRes: any = null;
        try {
            aiRes = await this.gemini.generate({
                prompt,
                systemInstruction,
                inlineData: pdfSlice ? pdfSlice.inlineData : null,
                expectJson: true,
                modelRole: 'primary',
            });
        } catch (jsonErr: any) {
            this.logger.warn(
                `askTextbookTutor JSON mode fallback to plain text: ${jsonErr?.message || jsonErr}`,
            );
            try {
                const plainReply = await this.gemini.generate({
                    prompt: `${prompt}\n\nRespond directly as helpful study text (plain markdown, no JSON wrapper).`,
                    systemInstruction: systemInstruction.replace(
                        '7. Return STRICT JSON only.',
                        '7. Reply directly in clean Markdown.',
                    ),
                    inlineData: null,
                    expectJson: false,
                    modelRole: 'primary',
                });
                aiRes = {
                    answer:
                        typeof plainReply === 'string'
                            ? plainReply
                            : String(plainReply?.answer || plainReply?.text || ''),
                    foundInTextbook: true,
                    detectedTopic: topic || ctx.chapter.title,
                    sourceCitations: [],
                };
            } catch (fallbackErr: any) {
                this.logger.error(
                    `askTextbookTutor final fallback error: ${fallbackErr?.message || fallbackErr}`,
                );
                throw new BadRequestException(
                    'AI Tutor is temporarily busy. Please try sending your message again in a moment.',
                );
            }
        }

        const rawAnswer =
            typeof aiRes?.answer === 'string' && aiRes.answer.trim()
                ? aiRes.answer.trim()
                : typeof aiRes === 'string' && aiRes.trim()
                    ? aiRes.trim()
                    : 'I am ready to help! Could you please tell me which topic or question from this chapter you would like me to explain?';

        const answerText = this.cleanMathFormatting(rawAnswer);

        const citationsMap = new Map<number, any>();
        if (!intent.isSmallTalk) {
            const rawCitations = Array.isArray(aiRes?.sourceCitations)
                ? aiRes.sourceCitations
                : [];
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
                        ctx.bounds.printedStartPage +
                        Math.max(0, p - ctx.bounds.startPdfPage);
                    citationsMap.set(p, {
                        pdfPage: p,
                        printedPage: printed,
                        label: `${ctx.className} → ${ctx.subjectName} → Ch ${ctx.chapter.number} → PDF p.${p}`,
                        excerpt: String(c?.excerpt || '').trim(),
                    });
                }
            }

            if (
                citationsMap.size === 0 &&
                retrievedChunks.length > 0 &&
                intent.intentTag === 'TEXTBOOK_QUERY'
            ) {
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
            recommendedLectures: intent.isSmallTalk ? [] : matchedLectures,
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
                recommendedLectures: intent.isSmallTalk ? [] : matchedLectures,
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
            languagePreference?: 'ENGLISH' | 'SIMPLE_ENGLISH' | 'URDU' | 'ROMAN_URDU';
        },
    ) {
        this.syncService.toObjectId(userId, 'user');
        const ctx = await this.resolveContext(dto.bookId, dto.chapterId);
        const mode: ExerciseSolveMode = dto.mode || 'COMPLETE_EXERCISE';
        const langPref = dto.languagePreference || 'ENGLISH';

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
                ? this.syncService
                    .slicePdfPagesBase64(dto.bookId, ctx.book.pdfUrl, exStart, exEnd, 10)
                    .catch(() => null)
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
            this.syncService
                .findMatchedLectures({
                    className: ctx.className,
                    subjectName: ctx.subjectName,
                    bookId: dto.bookId,
                    chapterId: dto.chapterId,
                    chapterNumber: ctx.chapter.number,
                    chapterTitle: ctx.chapter.title,
                    topic: targetExercises[0]?.topic || dto.specificQuestionText || '',
                })
                .catch(() => []),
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
            langPref === 'URDU'
                ? 'Write explanations in clear, proper Urdu script (اردو) while keeping exact textbook question wording, formulas, SI units, and final numeric answers accurate.'
                : langPref === 'ROMAN_URDU'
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
3. For EVERY Numerical Problem (category = "NUMERICAL"), you MUST provide ALL 6 fields: givenData, required, formula, substitution, calculation, finalAnswer (with SI units).
4. NEVER use raw LaTeX delimiters like $$...$$ or \\text{...}; write clean plain math with ×, ÷, ², ³, →.
5. If a scanned question is illegible or missing from this chapter, set "needsClarification": true and clearly state what is unclear instead of guessing.
6. ${languageInstruction}
7. Return STRICT JSON only.`;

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
                givenData: this.cleanMathFormatting(String(s?.givenData || '')),
                required: this.cleanMathFormatting(String(s?.required || '')),
                formula: this.cleanMathFormatting(String(s?.formula || '')),
                substitution: this.cleanMathFormatting(String(s?.substitution || '')),
                calculation: this.cleanMathFormatting(String(s?.calculation || '')),
                steps: Array.isArray(s?.steps)
                    ? s.steps
                        .map((st: any) => this.cleanMathFormatting(String(st)))
                        .filter(Boolean)
                    : [],
                explanation: this.cleanMathFormatting(String(s?.explanation || '')),
                finalAnswer: this.cleanMathFormatting(String(s?.finalAnswer || '')),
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