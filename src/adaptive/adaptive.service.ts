import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Book,
  BookDocument,
  Chapter,
  ChapterDocument,
  ClassLevel,
  ClassLevelDocument,
  QuizAttempt,
  QuizAttemptDocument,
  RecordedLecture,
  RecordedLectureDocument,
  StudentProfile,
  StudentProfileDocument,
  Subject,
  SubjectDocument,
  WeaknessReport,
  WeaknessReportDocument,
} from '../schemas/schemas';
import {
  SubjectPlaylist,
  SubjectPlaylistDocument,
} from '../playlists/playlist.schema';
import {
  StudentChapterProfile,
  StudentChapterProfileDocument,
} from './adaptive.schema';
import { GeminiService } from '../ai/gemini.service';
import {
  SyllabusPaperService,
  normalizeDifficulty,
} from '../ai/syllabus-paper.service';

export const SKILL_CATEGORIES = [
  'Definitions',
  'Basic Concepts',
  'Formulas',
  'Numerical Problems',
  'Conceptual Application',
] as const;

export type SkillCategory = (typeof SKILL_CATEGORIES)[number];

export type MasteryLevelName =
  | 'Needs Significant Improvement'
  | 'Beginner'
  | 'Developing'
  | 'Good Understanding'
  | 'Chapter Mastered';

@Injectable()
export class AdaptiveService {
  constructor(
    private readonly gemini: GeminiService,
    private readonly syllabusPaper: SyllabusPaperService,
    @InjectModel(StudentChapterProfile.name)
    private readonly chapterProfileModel: Model<StudentChapterProfileDocument>,
    @InjectModel(QuizAttempt.name)
    private readonly quizModel: Model<QuizAttemptDocument>,
    @InjectModel(WeaknessReport.name)
    private readonly weaknessModel: Model<WeaknessReportDocument>,
    @InjectModel(StudentProfile.name)
    private readonly studentProfileModel: Model<StudentProfileDocument>,
    @InjectModel(ClassLevel.name)
    private readonly classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name)
    private readonly subjectModel: Model<SubjectDocument>,
    @InjectModel(Book.name)
    private readonly bookModel: Model<BookDocument>,
    @InjectModel(Chapter.name)
    private readonly chapterModel: Model<ChapterDocument>,
    @InjectModel(RecordedLecture.name)
    private readonly lectureModel: Model<RecordedLectureDocument>,
    @InjectModel(SubjectPlaylist.name)
    private readonly playlistModel: Model<SubjectPlaylistDocument>,
  ) {}

  private normalizeClassName(input: string): string {
    const clean = String(input || '').trim();
    const m = clean.match(/(9|10|11|12)/);
    if (m) return `Class ${m[1]}`;
    return clean || 'Class 9';
  }

  private buildProfileKey(
    userId: string,
    className: string,
    subject: string,
    chapter: string,
  ): string {
    const norm = (s: string) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
    return `${userId}::${norm(this.normalizeClassName(className))}::${norm(subject)}::${norm(chapter)}`;
  }

  normalizeSkillCategory(rawCategory?: string, questionText = ''): SkillCategory {
    const raw = String(rawCategory || '')
      .trim()
      .toLowerCase();

    if (raw.includes('definition') || raw.includes('term')) {
      return 'Definitions';
    }
    if (raw.includes('formula') || raw.includes('equation') || raw.includes('unit')) {
      return 'Formulas';
    }
    if (
      raw.includes('numerical') ||
      raw.includes('problem') ||
      raw.includes('calculation') ||
      raw.includes('math')
    ) {
      return 'Numerical Problems';
    }
    if (raw.includes('application') || raw.includes('reasoning') || raw.includes('analytic')) {
      return 'Conceptual Application';
    }
    if (raw.includes('basic') || raw.includes('concept')) {
      return 'Basic Concepts';
    }

    const q = String(questionText || '').toLowerCase();
    if (
      /\b(calculate|find the value|if a body|velocity of|mass of|force of|acceleration of|how much|solve for|m\/s|kg|newton|ohm|joule|volt|ampere)\b/.test(
        q,
      ) &&
      /\d/.test(q)
    ) {
      return 'Numerical Problems';
    }
    if (
      /\b(formula|equation|si unit|unit of|expression for|represented by|law states|=)\b/.test(
        q,
      )
    ) {
      return 'Formulas';
    }
    if (
      /\b(define|definition|is called|is known as|refers to|what is meant by|term)\b/.test(
        q,
      )
    ) {
      return 'Definitions';
    }
    if (/\b(why|explain|compare|difference between|what happens if|predict|apply)\b/.test(q)) {
      return 'Conceptual Application';
    }
    return 'Basic Concepts';
  }

  private normalizeQuestionStem(text: string): string {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
  }

  computeMastery(attemptPercentages: number[]): {
    masteryLevel: MasteryLevelName;
    masteryScore: number;
    masteryNote: string;
    consecutiveHighScores: number;
    recommendedDifficulty: 'EASY' | 'MEDIUM' | 'HARD';
  } {
    if (!attemptPercentages || attemptPercentages.length === 0) {
      return {
        masteryLevel: 'Needs Significant Improvement',
        masteryScore: 0,
        masteryNote: 'No attempts recorded yet for this chapter.',
        consecutiveHighScores: 0,
        recommendedDifficulty: 'EASY',
      };
    }

    const latest = Number(attemptPercentages[attemptPercentages.length - 1]) || 0;
    const prev =
      attemptPercentages.length >= 2
        ? Number(attemptPercentages[attemptPercentages.length - 2]) || 0
        : latest;

    let consecutiveHighScores = 0;
    for (let i = attemptPercentages.length - 1; i >= 0; i--) {
      if (attemptPercentages[i] >= 90) consecutiveHighScores++;
      else break;
    }

    const highCount = attemptPercentages.filter((p) => p >= 90).length;
    const lastTwoAvg =
      attemptPercentages.length >= 2 ? Math.round((latest + prev) / 2) : latest;

    // Effective progression score: rewards steady improvement and reflects decline accurately
    const effectiveScore =
      attemptPercentages.length === 1
        ? latest
        : latest >= prev
          ? latest
          : Math.round(latest * 0.75 + prev * 0.25);

    // Consistency rule for Chapter Mastered (90-100%): never awarded from a single attempt alone
    const isConsistentlyMastered =
      attemptPercentages.length >= 2 &&
      latest >= 90 &&
      (highCount >= 2 || (prev >= 80 && lastTwoAvg >= 88));

    if (isConsistentlyMastered) {
      return {
        masteryLevel: 'Chapter Mastered',
        masteryScore: Math.max(90, Math.min(100, lastTwoAvg)),
        masteryNote: `Consistent mastery confirmed across ${attemptPercentages.length} attempts (latest ${latest}%). Ready to advance!`,
        consecutiveHighScores,
        recommendedDifficulty: 'HARD',
      };
    }

    if (latest >= 90 && attemptPercentages.length === 1) {
      return {
        masteryLevel: 'Good Understanding',
        masteryScore: 89,
        masteryNote:
          'Excellent first attempt (90%+)! Score 90%+ consistently on 1 more adaptive quiz to unlock Chapter Mastered.',
        consecutiveHighScores,
        recommendedDifficulty: 'HARD',
      };
    }

    if (effectiveScore >= 90) {
      return {
        masteryLevel: 'Good Understanding',
        masteryScore: 89,
        masteryNote:
          'Very strong recent score! Complete 1 more high-scoring adaptive quiz (90%+) to confirm consistent Chapter Mastery.',
        consecutiveHighScores,
        recommendedDifficulty: 'HARD',
      };
    }

    if (effectiveScore >= 75) {
      return {
        masteryLevel: 'Good Understanding',
        masteryScore: Math.min(89, Math.max(75, effectiveScore)),
        masteryNote:
          'Strong grasp of chapter concepts. Practice advanced numericals/application to reach Chapter Mastered (90%+).',
        consecutiveHighScores,
        recommendedDifficulty: 'HARD',
      };
    }

    if (effectiveScore >= 60) {
      return {
        masteryLevel: 'Developing',
        masteryScore: Math.min(74, Math.max(60, effectiveScore)),
        masteryNote:
          'Making solid progress. Focus on remaining weak skills and formulas to cross 75%.',
        consecutiveHighScores,
        recommendedDifficulty: 'MEDIUM',
      };
    }

    if (effectiveScore >= 40) {
      return {
        masteryLevel: 'Beginner',
        masteryScore: Math.min(59, Math.max(40, effectiveScore)),
        masteryNote:
          'Foundational understanding started. Revise core concepts and watch chapter lectures before retrying.',
        consecutiveHighScores,
        recommendedDifficulty: 'EASY',
      };
    }

    return {
      masteryLevel: 'Needs Significant Improvement',
      masteryScore: Math.min(39, Math.max(0, effectiveScore)),
      masteryNote:
        'Needs focused revision from textbook fundamentals and recorded chapter lectures before harder tests.',
      consecutiveHighScores,
      recommendedDifficulty: 'EASY',
    };
  }

  private async resolveChapterContext(
    className: string,
    subjectName: string,
    chapterTitle: string,
  ): Promise<{
    classDoc: any;
    subjectDoc: any;
    bookDoc: any;
    chapterDoc: any;
    allChapters: any[];
    nextChapter: any;
    matchedLectures: any[];
    completePlaylist: any;
  }> {
    await this.syllabusPaper.ensureCurriculumSeeded();
    const normClass = this.normalizeClassName(className);

    const classes = await this.classModel.find({ isActive: true }).lean();
    const classDoc =
      classes.find(
        (c: any) =>
          c.name.toLowerCase() === normClass.toLowerCase() ||
          c.name.toLowerCase() === String(className || '').trim().toLowerCase(),
      ) || null;

    let subjectDoc: any = null;
    if (classDoc) {
      const subjects = await this.subjectModel
        .find({ classId: classDoc._id, isActive: true })
        .lean();
      subjectDoc =
        subjects.find(
          (s: any) =>
            s.name.toLowerCase() === String(subjectName || '').trim().toLowerCase(),
        ) || null;
    }

    let allChapters: any[] = [];
    let bookDoc: any = null;
    if (subjectDoc) {
      const [chapters, books] = await Promise.all([
        this.chapterModel
          .find({ subjectId: subjectDoc._id })
          .sort({ number: 1 })
          .lean(),
        this.bookModel
          .find({ subjectId: subjectDoc._id })
          .sort({ createdAt: -1 })
          .lean(),
      ]);
      allChapters = chapters;
      bookDoc = books[0] || null;
    }

    const chClean = String(chapterTitle || '').trim().toLowerCase();
    const chapterDoc =
      allChapters.find((c: any) => c.title.toLowerCase() === chClean) ||
      allChapters.find(
        (c: any) =>
          chClean &&
          (chClean.includes(c.title.toLowerCase()) ||
            c.title.toLowerCase().includes(chClean)),
      ) ||
      null;

    let nextChapter: any = null;
    if (chapterDoc && allChapters.length > 0) {
      const idx = allChapters.findIndex(
        (c: any) => c._id.toString() === chapterDoc._id.toString(),
      );
      if (idx >= 0 && idx + 1 < allChapters.length) {
        nextChapter = allChapters[idx + 1];
      }
    }

    // Pull real YouTube chapter lectures & subject playlists from SubjectPlaylist
    const playlists = await this.playlistModel
      .find({
        className: normClass,
        subjectName: { $regex: new RegExp(`^${String(subjectName || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        isActive: { $ne: false },
        isSystemMarker: { $ne: true },
      })
      .sort({ chapterNumber: 1, createdAt: 1 })
      .lean();

    const completePlaylist =
      playlists.find((p: any) => p.linkType !== 'chapter_wise') || null;

    const matchedLectures = playlists
      .filter((p: any) => {
        if (p.linkType !== 'chapter_wise') return false;
        if (chapterDoc && p.chapterId && p.chapterId === chapterDoc._id.toString()) {
          return true;
        }
        if (
          chapterDoc &&
          typeof p.chapterNumber === 'number' &&
          p.chapterNumber === chapterDoc.number
        ) {
          return true;
        }
        if (
          p.chapterName &&
          chClean &&
          (p.chapterName.toLowerCase() === chClean ||
            p.chapterName.toLowerCase().includes(chClean) ||
            chClean.includes(p.chapterName.toLowerCase()))
        ) {
          return true;
        }
        return false;
      })
      .map((p: any) => ({
        id: p._id.toString(),
        title: p.lectureTitle || p.playlistTitle || `${chapterTitle} Lecture`,
        youtubeUrl: p.youtubeUrl || p.playlistUrl || '',
        chapterName: p.chapterName || chapterTitle,
      }));

    // Fallback to RecordedLecture if no SubjectPlaylist chapter link exists
    if (matchedLectures.length === 0 && chapterDoc) {
      const recLectures = await this.lectureModel
        .find({ chapterId: chapterDoc._id, isPublished: true })
        .lean();
      for (const rl of recLectures) {
        const url = rl.youtubeUrl || rl.videoUrl || rl.playlistUrl || '';
        if (url) {
          matchedLectures.push({
            id: rl._id.toString(),
            title: rl.title,
            youtubeUrl: url,
            chapterName: chapterDoc.title,
          });
        }
      }
    }

    return {
      classDoc,
      subjectDoc,
      bookDoc,
      chapterDoc,
      allChapters,
      nextChapter,
      matchedLectures,
      completePlaylist: completePlaylist
        ? {
            id: completePlaylist._id.toString(),
            title: completePlaylist.playlistTitle || `${subjectName} Complete Playlist`,
            youtubeUrl:
              completePlaylist.youtubeUrl || completePlaylist.playlistUrl || '',
          }
        : null,
    };
  }

  private buildPersonalizedRoadmap(params: {
    className: string;
    subject: string;
    chapter: string;
    chapterNumber: number;
    masteryLevel: MasteryLevelName;
    latestScore: number;
    attemptsCount: number;
    weakSkills: Record<string, any>[];
    weakTopics: Record<string, any>[];
    matchedLectures: any[];
    completePlaylist: any;
    nextChapter: any;
  }): Record<string, any>[] {
    const {
      className,
      subject,
      chapter,
      masteryLevel,
      latestScore,
      attemptsCount,
      weakSkills,
      weakTopics,
      matchedLectures,
      completePlaylist,
      nextChapter,
    } = params;

    const weakestSkill = weakSkills[0]?.category || 'Core Concepts';
    const secondWeakSkill = weakSkills[1]?.category || '';
    const weakTopicNames = weakTopics
      .slice(0, 3)
      .map((t) => t.topic)
      .filter(Boolean);

    const primaryLecture = matchedLectures[0] || completePlaylist || null;
    const isMastered = masteryLevel === 'Chapter Mastered';
    const isGood = masteryLevel === 'Good Understanding' || isMastered;
    const isDeveloping = masteryLevel === 'Developing' || isGood;

    const adaptiveQuizUrl = `/quiz?mode=adaptive&className=${encodeURIComponent(className)}&subject=${encodeURIComponent(subject)}&chapter=${encodeURIComponent(chapter)}`;
    const finalAssessmentUrl = `/quiz?mode=final&className=${encodeURIComponent(className)}&subject=${encodeURIComponent(subject)}&chapter=${encodeURIComponent(chapter)}&difficulty=Hard`;
    const assistantUrl = `/assistant`;
    const lecturesUrl = `/lectures`;

    return [
      {
        step: 1,
        type: 'REVISION',
        title:
          weakSkills.length > 0
            ? `Revise weak ${weakestSkill.toLowerCase()}${secondWeakSkill ? ` & ${secondWeakSkill.toLowerCase()}` : ''}`
            : `Review textbook summary for ${chapter}`,
        description:
          weakTopicNames.length > 0
            ? `Focus first on: ${weakTopicNames.join(', ')}. Open the chapter book notes or ask AI Study Assistant for step-by-step clarification.`
            : `Review key definitions, formulas, and core concepts of ${chapter} from your textbook.`,
        status: isGood ? 'completed' : 'in_progress',
        actionLabel: 'Revise with AI Assistant',
        targetUrl: assistantUrl,
        lectureUrl: '',
      },
      {
        step: 2,
        type: 'LECTURE',
        title: primaryLecture
          ? `Watch recommended lecture: ${primaryLecture.title}`
          : `Watch recorded lectures for ${chapter}`,
        description:
          matchedLectures.length > 0
            ? `${matchedLectures.length} chapter-specific recorded lecture(s) available for ${chapter}.`
            : completePlaylist
              ? `Watch the ${subject} complete YouTube playlist to strengthen your understanding.`
              : `Open Recorded Lectures to watch ${className} ${subject} video lessons.`,
        status: isGood ? 'completed' : isDeveloping ? 'in_progress' : 'upcoming',
        actionLabel: primaryLecture ? 'Watch on YouTube' : 'Open Recorded Lectures',
        targetUrl: lecturesUrl,
        lectureUrl: primaryLecture?.youtubeUrl || '',
      },
      {
        step: 3,
        type: 'PRACTICE',
        title:
          weakSkills.some((s) => s.category === 'Numerical Problems')
            ? `Practice ${chapter} numerical problems & formulas`
            : `Practice targeted ${weakestSkill.toLowerCase()} exercises`,
        description:
          weakSkills.length > 0
            ? `Your current accuracy in ${weakestSkill} is ${weakSkills[0].accuracy}%. Solve focused step-by-step practice questions to lift it above 75%.`
            : `Solve mixed conceptual and application questions from ${chapter}.`,
        status: isGood ? 'completed' : isDeveloping ? 'in_progress' : 'upcoming',
        actionLabel: 'Start Targeted Practice',
        targetUrl: adaptiveQuizUrl,
        lectureUrl: '',
      },
      {
        step: 4,
        type: 'ADAPTIVE_QUIZ',
        title: 'Attempt a targeted Adaptive AI Quiz',
        description: `AI automatically prioritizes your weakest skills (${weakSkills
          .slice(0, 2)
          .map((s) => `${s.category} ${s.accuracy}%`)
          .join(', ') || 'all topics'}) and skips mastered repetitive questions.`,
        status:
          isMastered
            ? 'completed'
            : latestScore >= 75 && attemptsCount >= 2
              ? 'completed'
              : 'in_progress',
        actionLabel: 'Launch Adaptive Quiz',
        targetUrl: adaptiveQuizUrl,
        lectureUrl: '',
      },
      {
        step: 5,
        type: 'FINAL_ASSESSMENT',
        title: isMastered && nextChapter
          ? `Ready for Next Chapter: Ch ${nextChapter.number} (${nextChapter.title})`
          : 'Complete Final Chapter Mastery Assessment',
        description: isMastered
          ? nextChapter
            ? `You have mastered ${chapter}! Move ahead to Chapter ${nextChapter.number}: ${nextChapter.title}.`
            : `You have mastered ${chapter}! Review past papers for full board-exam readiness.`
          : 'Score 90%+ consistently across attempts on Hard/Board-level questions to unlock Chapter Mastered status.',
        status: isMastered ? 'completed' : isGood ? 'in_progress' : 'upcoming',
        actionLabel:
          isMastered && nextChapter
            ? `Start Ch ${nextChapter.number} Quiz`
            : 'Take Final Assessment',
        targetUrl:
          isMastered && nextChapter
            ? `/quiz?mode=adaptive&className=${encodeURIComponent(className)}&subject=${encodeURIComponent(subject)}&chapter=${encodeURIComponent(nextChapter.title)}`
            : finalAssessmentUrl,
        lectureUrl: '',
      },
    ];
  }

  private buildNextChapterRecommendation(params: {
    chapter: string;
    masteryLevel: MasteryLevelName;
    latestScore: number;
    trend: string;
    stillWeakTopics: string[];
    nextChapter: any;
  }) {
    const {
      chapter,
      masteryLevel,
      latestScore,
      trend,
      stillWeakTopics,
      nextChapter,
    } = params;

    const ready =
      masteryLevel === 'Chapter Mastered' ||
      (masteryLevel === 'Good Understanding' && latestScore >= 80);

    if (masteryLevel === 'Chapter Mastered') {
      return {
        ready: true,
        status: 'ADVANCE_MASTERED',
        headline: nextChapter
          ? `Chapter Mastered! Ready for Chapter ${nextChapter.number}: ${nextChapter.title}`
          : `Chapter Mastered! Ready for Board Past Paper Practice`,
        reason: `Consistent high performance in "${chapter}" confirms strong mastery. You are ready to move forward (all chapters remain open anytime).`,
        nextChapterNumber: nextChapter?.number || null,
        nextChapterTitle: nextChapter?.title || null,
      };
    }

    if (ready) {
      return {
        ready: true,
        status: 'READY_TO_ADVANCE',
        headline: nextChapter
          ? `Good Understanding! You can advance to Chapter ${nextChapter.number}: ${nextChapter.title}`
          : `Good Understanding! Take 1 more 90%+ quiz to lock Mastery`,
        reason: `Your latest score (${latestScore}%) shows strong understanding. You can move to the next chapter now or take 1 more adaptive quiz to earn Chapter Mastered.`,
        nextChapterNumber: nextChapter?.number || null,
        nextChapterTitle: nextChapter?.title || null,
      };
    }

    return {
      ready: false,
      status: 'REVISE_FIRST',
      headline: `Recommended: Revise & Practice "${chapter}" before advancing`,
      reason:
        stillWeakTopics.length > 0
          ? `Your current level is ${masteryLevel} (${latestScore}%${trend === 'DECLINING' ? ', declining trend' : ''}). Strengthen ${stillWeakTopics.slice(0, 2).join(' & ')} with an adaptive quiz first. (Other chapters remain unlocked anytime.)`
          : `Your current level is ${masteryLevel} (${latestScore}%). Watch the chapter lecture and try an adaptive quiz to cross 75%+. (Other chapters remain unlocked anytime.)`,
      nextChapterNumber: nextChapter?.number || null,
      nextChapterTitle: nextChapter?.title || null,
    };
  }

  /**
   * Recomputes the StudentChapterProfile from ALL real QuizAttempts for (userId, className, subject, chapter)
   */
  async recomputeChapterProfile(
    userId: string,
    className: string,
    subject: string,
    chapter: string,
    latestAttemptDoc?: any,
  ): Promise<{
    profile: any;
    comparison: Record<string, any>;
    skillBreakdown: Record<string, any>[];
  }> {
    const normClass = this.normalizeClassName(className);
    const cleanSubject = String(subject || 'Physics').trim();
    const cleanChapter = String(chapter || 'General').trim();
    const userObjectId = Types.ObjectId.isValid(userId)
      ? new Types.ObjectId(userId)
      : (userId as any);

    const allChapterAttempts = await this.quizModel
      .find({
        userId: userObjectId,
        subject: { $regex: new RegExp(`^${cleanSubject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        chapter: { $regex: new RegExp(`^${cleanChapter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
      })
      .sort({ createdAt: 1 })
      .lean();

    const attempts =
      allChapterAttempts.length > 0
        ? allChapterAttempts
        : latestAttemptDoc
          ? [latestAttemptDoc]
          : [];

    const context = await this.resolveChapterContext(
      normClass,
      cleanSubject,
      cleanChapter,
    );

    const attemptPercentages = attempts.map((a: any) => Number(a.percentage) || 0);
    const attemptsCount = attempts.length;
    const firstAttemptScore = attemptPercentages[0] ?? 0;
    const latestScore = attemptPercentages[attemptsCount - 1] ?? 0;
    const previousScore =
      attemptsCount >= 2 ? attemptPercentages[attemptsCount - 2] : latestScore;
    const bestScore =
      attemptsCount > 0 ? Math.max(...attemptPercentages) : 0;
    const averageScore =
      attemptsCount > 0
        ? Math.round(
            attemptPercentages.reduce((sum, p) => sum + p, 0) / attemptsCount,
          )
        : 0;
    const scoreDelta = attemptsCount >= 2 ? latestScore - previousScore : 0;

    let trend = 'FIRST_ATTEMPT';
    if (attemptsCount >= 2) {
      if (scoreDelta >= 4) trend = 'IMPROVING';
      else if (scoreDelta <= -4) trend = 'DECLINING';
      else trend = 'STABLE';
    }

    const mastery = this.computeMastery(attemptPercentages);

    // Aggregate Skill Category stats & Topic stats across all attempts + track previous vs latest
    const skillAgg = new Map<
      SkillCategory,
      { attempted: number; correct: number; wrong: number }
    >();
    const prevTopicAgg = new Map<string, { attempted: number; correct: number }>();
    const currTopicAgg = new Map<
      string,
      { topic: string; attempted: number; correct: number; wrong: number }
    >();
    const latestSkillAgg = new Map<
      SkillCategory,
      { attempted: number; correct: number }
    >();
    const askedStemsSet = new Set<string>();

    attempts.forEach((att: any, attIdx: number) => {
      const isLatest = attIdx === attempts.length - 1;
      const qs: any[] = Array.isArray(att.questions) ? att.questions : [];
      for (const q of qs) {
        const skill = this.normalizeSkillCategory(q.skillCategory, q.question);
        const sCur = skillAgg.get(skill) || {
          attempted: 0,
          correct: 0,
          wrong: 0,
        };
        sCur.attempted += 1;
        if (q.isCorrect) sCur.correct += 1;
        else sCur.wrong += 1;
        skillAgg.set(skill, sCur);

        if (isLatest) {
          const ls = latestSkillAgg.get(skill) || { attempted: 0, correct: 0 };
          ls.attempted += 1;
          if (q.isCorrect) ls.correct += 1;
          latestSkillAgg.set(skill, ls);
        }

        const topicName = String(q.topic || cleanChapter).trim();
        const tKey = topicName.toLowerCase();
        if (!isLatest) {
          const pt = prevTopicAgg.get(tKey) || { attempted: 0, correct: 0 };
          pt.attempted += 1;
          if (q.isCorrect) pt.correct += 1;
          prevTopicAgg.set(tKey, pt);
        }
        const ct = currTopicAgg.get(tKey) || {
          topic: topicName,
          attempted: 0,
          correct: 0,
          wrong: 0,
        };
        ct.attempted += 1;
        if (q.isCorrect) ct.correct += 1;
        else ct.wrong += 1;
        currTopicAgg.set(tKey, ct);

        const stem = this.normalizeQuestionStem(q.question);
        if (stem) askedStemsSet.add(stem);
      }
    });

    const skillStats = SKILL_CATEGORIES.map((category) => {
      const stat = skillAgg.get(category);
      if (!stat || stat.attempted === 0) return null;
      const accuracy = Math.round((stat.correct / stat.attempted) * 100);
      return {
        category,
        attempted: stat.attempted,
        correct: stat.correct,
        wrong: stat.wrong,
        accuracy,
        status:
          accuracy >= 80 ? 'Strong' : accuracy >= 60 ? 'Developing' : 'Weak',
      };
    }).filter(Boolean) as Record<string, any>[];

    const latestAttemptSkillBreakdown = SKILL_CATEGORIES.map((category) => {
      const stat = latestSkillAgg.get(category);
      if (!stat || stat.attempted === 0) return null;
      const accuracy = Math.round((stat.correct / stat.attempted) * 100);
      return {
        category,
        total: stat.attempted,
        correct: stat.correct,
        accuracy,
        status:
          accuracy >= 80 ? 'Strong' : accuracy >= 60 ? 'Developing' : 'Weak',
      };
    }).filter(Boolean) as Record<string, any>[];

    const topicStats = Array.from(currTopicAgg.values())
      .map((t) => {
        const accuracy = Math.round((t.correct / Math.max(1, t.attempted)) * 100);
        const prevT = prevTopicAgg.get(t.topic.toLowerCase());
        const prevAcc =
          prevT && prevT.attempted > 0
            ? Math.round((prevT.correct / prevT.attempted) * 100)
            : null;
        const delta = prevAcc !== null ? accuracy - prevAcc : 0;
        return {
          topic: t.topic,
          attempted: t.attempted,
          correct: t.correct,
          wrong: t.wrong,
          accuracy,
          previousAccuracy: prevAcc,
          delta,
          status:
            accuracy >= 80 ? 'Strong' : accuracy >= 60 ? 'Developing' : 'Weak',
        };
      })
      .sort((a, b) => a.accuracy - b.accuracy);

    const improvedConcepts: string[] = [];
    for (const t of topicStats) {
      if (
        (t.previousAccuracy !== null && t.delta >= 5) ||
        (attemptsCount >= 2 && t.accuracy >= 75 && scoreDelta > 0)
      ) {
        improvedConcepts.push(t.topic);
      }
    }
    if (improvedConcepts.length === 0 && scoreDelta > 0) {
      skillStats
        .filter((s) => s.accuracy >= 75)
        .forEach((s) => improvedConcepts.push(s.category));
    }

    const stillWeakTopics = topicStats
      .filter((t) => t.accuracy < 70)
      .map((t) => t.topic);

    const weakSkills = skillStats
      .filter((s) => s.accuracy < 75)
      .sort((a, b) => a.accuracy - b.accuracy);

    const attemptHistory = attempts.map((a: any, i: number) => ({
      attemptId: a._id ? a._id.toString() : `att-${i + 1}`,
      attemptNumber: i + 1,
      percentage: Number(a.percentage) || 0,
      score: Number(a.score) || 0,
      totalMarks: Number(a.totalMarks) || 0,
      difficulty: a.difficulty || 'Medium',
      isAdaptive: Boolean(a.isAdaptive),
      createdAt: a.createdAt || new Date(),
    }));

    const nextChapterRecommendation = this.buildNextChapterRecommendation({
      chapter: context.chapterDoc?.title || cleanChapter,
      masteryLevel: mastery.masteryLevel,
      latestScore,
      trend,
      stillWeakTopics,
      nextChapter: context.nextChapter,
    });

    const studyRoadmap = this.buildPersonalizedRoadmap({
      className: normClass,
      subject: cleanSubject,
      chapter: context.chapterDoc?.title || cleanChapter,
      chapterNumber: context.chapterDoc?.number || 0,
      masteryLevel: mastery.masteryLevel,
      latestScore,
      attemptsCount,
      weakSkills,
      weakTopics: topicStats.filter((t) => t.accuracy < 75),
      matchedLectures: context.matchedLectures,
      completePlaylist: context.completePlaylist,
      nextChapter: context.nextChapter,
    });

    const uniqueKey = this.buildProfileKey(
      userId,
      normClass,
      cleanSubject,
      context.chapterDoc?.title || cleanChapter,
    );

    const savedProfile = await this.chapterProfileModel
      .findOneAndUpdate(
        { uniqueKey },
        {
          userId: userObjectId,
          className: normClass,
          subject: cleanSubject,
          chapter: context.chapterDoc?.title || cleanChapter,
          chapterNumber: context.chapterDoc?.number || 0,
          uniqueKey,
          attemptsCount,
          firstAttemptScore,
          previousScore,
          latestScore,
          bestScore,
          averageScore,
          scoreDelta,
          consecutiveHighScores: mastery.consecutiveHighScores,
          trend,
          masteryLevel: mastery.masteryLevel,
          masteryScore: mastery.masteryScore,
          masteryNote: mastery.masteryNote,
          recommendedDifficulty: mastery.recommendedDifficulty,
          skillStats,
          topicStats,
          improvedConcepts: Array.from(new Set(improvedConcepts)).slice(0, 6),
          stillWeakTopics: Array.from(new Set(stillWeakTopics)).slice(0, 6),
          attemptHistory: attemptHistory.slice(-20),
          readyForNextChapter: nextChapterRecommendation.ready,
          nextChapterRecommendation,
          studyRoadmap,
          askedQuestionStems: Array.from(askedStemsSet).slice(-40),
          lastAttemptAt: new Date(),
        },
        { new: true, upsert: true },
      )
      .lean();

    const comparison = {
      attemptNumber: attemptsCount,
      firstAttemptScore,
      previousScore: attemptsCount >= 2 ? previousScore : null,
      latestScore,
      scoreDelta,
      trend,
      masteryLevel: mastery.masteryLevel,
      masteryScore: mastery.masteryScore,
      masteryNote: mastery.masteryNote,
      improvedConcepts: Array.from(new Set(improvedConcepts)).slice(0, 6),
      stillWeakTopics: Array.from(new Set(stillWeakTopics)).slice(0, 6),
      readyForNextChapter: nextChapterRecommendation.ready,
      nextChapterRecommendation,
      attemptHistory: attemptHistory.slice(-10),
    };

    return {
      profile: savedProfile,
      comparison,
      skillBreakdown: latestAttemptSkillBreakdown,
    };
  }

  /**
   * Called automatically from FeaturesService.submitQuiz after EVERY quiz submission
   */
  async recordAttemptAndUpdateProfile(userId: string, attemptDoc: any) {
    const className = this.normalizeClassName(attemptDoc.className || 'Class 9');
    const subject = String(attemptDoc.subject || 'Physics').trim();
    const rawChapter = String(attemptDoc.chapter || '').trim();

    // Determine which chapter(s) were tested
    const chaptersToUpdate = new Set<string>();
    if (
      rawChapter &&
      rawChapter.toLowerCase() !== 'all chapters' &&
      rawChapter.toLowerCase() !== 'general'
    ) {
      chaptersToUpdate.add(rawChapter);
    } else if (Array.isArray(attemptDoc.chapterBreakdown)) {
      for (const cb of attemptDoc.chapterBreakdown) {
        if (cb?.chapter && cb.chapter !== 'General') {
          chaptersToUpdate.add(cb.chapter);
        }
      }
    }
    if (chaptersToUpdate.size === 0) {
      chaptersToUpdate.add(rawChapter || 'General');
    }

    let primaryResult: any = null;
    for (const chName of chaptersToUpdate) {
      const res = await this.recomputeChapterProfile(
        userId,
        className,
        subject,
        chName,
        attemptDoc,
      );
      if (!primaryResult) primaryResult = res;
    }

    // Persist skillBreakdown + comparisonMeta back onto QuizAttempt document
    let updatedAttempt = attemptDoc;
    if (attemptDoc?._id && primaryResult) {
      updatedAttempt = await this.quizModel
        .findByIdAndUpdate(
          attemptDoc._id,
          {
            chapterNumber: primaryResult.profile?.chapterNumber || null,
            skillBreakdown: primaryResult.skillBreakdown || [],
            comparisonMeta: primaryResult.comparison || null,
          },
          { new: true },
        )
        .lean();
    }

    return {
      updatedAttempt,
      profile: primaryResult?.profile || null,
      comparison: primaryResult?.comparison || null,
      skillBreakdown: primaryResult?.skillBreakdown || [],
      studyRoadmap: primaryResult?.profile?.studyRoadmap || [],
      nextChapterRecommendation:
        primaryResult?.profile?.nextChapterRecommendation || null,
    };
  }

  /**
   * Syncs any older QuizAttempts into StudentChapterProfile so existing students immediately have analytics
   */
  private async ensureProfilesBackfilled(userId: string) {
    const userObjectId = Types.ObjectId.isValid(userId)
      ? new Types.ObjectId(userId)
      : (userId as any);

    const [existingProfilesCount, attempts] = await Promise.all([
      this.chapterProfileModel.countDocuments({ userId: userObjectId }),
      this.quizModel
        .find({ userId: userObjectId })
        .select('className subject chapter')
        .sort({ createdAt: 1 })
        .lean(),
    ]);

    if (attempts.length === 0 || existingProfilesCount > 0) return;

    const uniqueCombos = new Map<
      string,
      { className: string; subject: string; chapter: string }
    >();
    for (const a of attempts) {
      const ch = String(a.chapter || '').trim();
      if (!ch || ch.toLowerCase() === 'all chapters') continue;
      const key = this.buildProfileKey(userId, a.className, a.subject, ch);
      if (!uniqueCombos.has(key)) {
        uniqueCombos.set(key, {
          className: a.className,
          subject: a.subject,
          chapter: ch,
        });
      }
    }

    for (const combo of uniqueCombos.values()) {
      await this.recomputeChapterProfile(
        userId,
        combo.className,
        combo.subject,
        combo.chapter,
      );
    }
  }

  /**
   * Preview Chapter Adaptive Profile before launching an Adaptive Quiz
   */
  async getChapterAdaptiveProfile(
    userId: string,
    className: string,
    subject: string,
    chapter: string,
  ) {
    await this.ensureProfilesBackfilled(userId);
    const normClass = this.normalizeClassName(className);
    const context = await this.resolveChapterContext(normClass, subject, chapter);
    const resolvedChapterTitle = context.chapterDoc?.title || chapter;

    const uniqueKey = this.buildProfileKey(
      userId,
      normClass,
      subject,
      resolvedChapterTitle,
    );
    const profile = await this.chapterProfileModel.findOne({ uniqueKey }).lean();

    const adaptivePlan = this.buildAdaptiveBlueprint(profile, 8);

    return {
      className: normClass,
      subject,
      chapter: resolvedChapterTitle,
      chapterNumber: context.chapterDoc?.number || 0,
      bookTitle: context.bookDoc?.title || `${normClass} ${subject} Textbook`,
      hasTextbookContent: Boolean(
        context.chapterDoc?.rawText || context.chapterDoc?.aiAnalysis,
      ),
      profile: profile || null,
      adaptivePlan,
      matchedLectures: context.matchedLectures,
      completePlaylist: context.completePlaylist,
      nextChapter: context.nextChapter
        ? {
            number: context.nextChapter.number,
            title: context.nextChapter.title,
          }
        : null,
    };
  }

  private buildAdaptiveBlueprint(profile: any, questionCount: number) {
    if (!profile || !profile.attemptsCount) {
      return {
        isPersonalized: false,
        recommendedDifficulty: 'MEDIUM',
        summary:
          'Diagnostic Baseline Mode: Balanced mix across Definitions, Basic Concepts, Formulas, and Numerical Problems to detect your strengths and weaknesses.',
        skillAllocation: [
          { category: 'Definitions', targetCount: Math.max(1, Math.round(questionCount * 0.2)) },
          { category: 'Basic Concepts', targetCount: Math.max(1, Math.round(questionCount * 0.25)) },
          { category: 'Formulas', targetCount: Math.max(1, Math.round(questionCount * 0.2)) },
          { category: 'Numerical Problems', targetCount: Math.max(1, Math.round(questionCount * 0.2)) },
          { category: 'Conceptual Application', targetCount: Math.max(1, questionCount - Math.max(1, Math.round(questionCount * 0.2)) * 3 - Math.max(1, Math.round(questionCount * 0.25))) },
        ],
        focusWeakTopics: [],
        reducedMasteredTopics: [],
        avoidedQuestionsCount: 0,
      };
    }

    const skillStats: any[] = Array.isArray(profile.skillStats)
      ? profile.skillStats
      : [];
    const topicStats: any[] = Array.isArray(profile.topicStats)
      ? profile.topicStats
      : [];

    // Weight inversely proportional to accuracy: weaker skills get significantly more questions!
    const weights = SKILL_CATEGORIES.map((cat) => {
      const found = skillStats.find((s) => s.category === cat);
      const acc = found ? Number(found.accuracy) : 65;
      // e.g. 25% accuracy -> weight 85; 40% -> 70; 80% -> 20; 90% -> 10
      const weight = acc >= 85 ? 8 : acc >= 75 ? 18 : Math.max(25, 110 - acc);
      return { category: cat, accuracy: acc, weight };
    });

    const totalWeight = weights.reduce((s, w) => s + w.weight, 0);
    let assigned = 0;
    const skillAllocation = weights
      .sort((a, b) => b.weight - a.weight)
      .map((w, idx) => {
        let count = Math.round((w.weight / totalWeight) * questionCount);
        if (idx === 0 && count < 2 && questionCount >= 4) count = 2;
        if (assigned + count > questionCount) {
          count = Math.max(0, questionCount - assigned);
        }
        assigned += count;
        return {
          category: w.category,
          previousAccuracy: w.accuracy,
          targetCount: count,
          priority: w.accuracy < 60 ? 'High Focus' : w.accuracy < 80 ? 'Reinforce' : 'Light Review',
        };
      });

    if (assigned < questionCount && skillAllocation.length > 0) {
      skillAllocation[0].targetCount += questionCount - assigned;
    }

    const focusWeakTopics = topicStats
      .filter((t) => t.accuracy < 75)
      .sort((a, b) => a.accuracy - b.accuracy)
      .slice(0, 5)
      .map((t) => `${t.topic} (${t.accuracy}%)`);

    const reducedMasteredTopics = topicStats
      .filter((t) => t.accuracy >= 85)
      .slice(0, 4)
      .map((t) => `${t.topic} (${t.accuracy}%)`);

    const topWeakSkills = skillAllocation
      .filter((s) => s.targetCount > 0 && s.previousAccuracy < 75)
      .slice(0, 2)
      .map((s) => `${s.category} (${s.targetCount} Qs)`);

    return {
      isPersonalized: true,
      recommendedDifficulty: profile.recommendedDifficulty || 'MEDIUM',
      summary:
        topWeakSkills.length > 0
          ? `Adaptive Tutor active: Focusing heavily on ${topWeakSkills.join(' & ')} while reducing repetitive questions from mastered topics. Difficulty auto-calibrated to ${profile.recommendedDifficulty}.`
          : `Adaptive Progression active: Gradually increasing challenge to ${profile.recommendedDifficulty} to confirm consistent Chapter Mastery.`,
      skillAllocation: skillAllocation.filter((s) => s.targetCount > 0),
      focusWeakTopics,
      reducedMasteredTopics,
      avoidedQuestionsCount: (profile.askedQuestionStems || []).length,
    };
  }

  /**
   * Intelligent Adaptive Quiz Generator grounded strictly in uploaded Book & Chapter content
   */
  async generateAdaptiveQuiz(
    userId: string,
    body: {
      className: string;
      board?: string;
      subject: string;
      chapter: string;
      topic?: string;
      difficulty?: string;
      questionCount?: number;
      adaptiveMode?: string;
    },
  ) {
    if (!body?.chapter || body.chapter === 'All Chapters') {
      throw new BadRequestException(
        'Please select a specific chapter for Adaptive AI Quiz so AI can tailor questions accurately.',
      );
    }

    const normClass = this.normalizeClassName(body.className || 'Class 9');
    const subjectName = String(body.subject || 'Physics').trim();
    const board = String(body.board || 'FBISE').trim();
    const count = Math.min(15, Math.max(4, Number(body.questionCount) || 6));

    const context = await this.resolveChapterContext(
      normClass,
      subjectName,
      body.chapter,
    );

    if (!context.chapterDoc) {
      throw new BadRequestException(
        `Chapter "${body.chapter}" was not found in ${normClass} ${subjectName}.`,
      );
    }

    const chapterTitle = context.chapterDoc.title;
    const uniqueKey = this.buildProfileKey(
      userId,
      normClass,
      subjectName,
      chapterTitle,
    );
    const profile = await this.chapterProfileModel.findOne({ uniqueKey }).lean();

    const adaptiveMode =
      body.adaptiveMode === 'FINAL_ASSESSMENT'
        ? 'FINAL_ASSESSMENT'
        : 'ADAPTIVE';

    const blueprint = this.buildAdaptiveBlueprint(profile, count);
    const difficulty =
      adaptiveMode === 'FINAL_ASSESSMENT'
        ? 'HARD'
        : body.difficulty && body.difficulty !== 'Auto'
          ? normalizeDifficulty(body.difficulty)
          : normalizeDifficulty(blueprint.recommendedDifficulty);

    // Gather ACTUAL uploaded textbook & chapter content from MongoDB
    const ch = context.chapterDoc;
    const chapterTopics = Array.from(
      new Set([
        ...(ch.importantTopics || []),
        ...(ch.topics || []),
        ch.title,
      ]),
    );

    let textbookSourceBlock = `Book: ${context.bookDoc?.title || `${normClass} ${subjectName} Textbook`}\nChapter ${ch.number}: ${ch.title}\nAllowed Topics: ${chapterTopics.join(', ')}\n`;
    if (ch.overview) {
      textbookSourceBlock += `Chapter Overview: ${ch.overview}\n`;
    }
    if (ch.aiAnalysis) {
      const defs = Array.isArray(ch.aiAnalysis.definitions)
        ? ch.aiAnalysis.definitions
            .slice(0, 10)
            .map((d: any) => `${d.term}: ${d.definition}`)
            .join('; ')
        : '';
      const keyConcepts = Array.isArray(ch.aiAnalysis.keyConcepts)
        ? ch.aiAnalysis.keyConcepts.slice(0, 10).join('; ')
        : '';
      if (defs) textbookSourceBlock += `Key Definitions: ${defs}\n`;
      if (keyConcepts) textbookSourceBlock += `Key Concepts: ${keyConcepts}\n`;
    }
    if (ch.rawText && ch.rawText.trim().length > 80) {
      textbookSourceBlock += `\n--- ACTUAL UPLOADED TEXTBOOK CHAPTER EXCERPT ---\n${ch.rawText.trim().slice(0, 12000)}\n--- END EXCERPT ---\n`;
    }

    // Collect recent previously asked questions in this chapter to prevent repetition
    const userObjectId = Types.ObjectId.isValid(userId)
      ? new Types.ObjectId(userId)
      : (userId as any);
    const recentAttempts = await this.quizModel
      .find({
        userId: userObjectId,
        subject: { $regex: new RegExp(`^${subjectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        chapter: { $regex: new RegExp(`^${chapterTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
      })
      .sort({ createdAt: -1 })
      .limit(6)
      .select('questions.question')
      .lean();

    const previouslyAskedList: string[] = [];
    for (const att of recentAttempts) {
      for (const q of (att.questions || []) as any[]) {
        if (q?.question && previouslyAskedList.length < 25) {
          previouslyAskedList.push(String(q.question).trim());
        }
      }
    }

    const skillAllocationText = blueprint.skillAllocation
      .map(
        (s: any) =>
          `- ${s.category}: Generate EXACTLY ${s.targetCount} question(s)${s.previousAccuracy !== undefined ? ` (Student past accuracy: ${s.previousAccuracy}%)` : ''}`,
      )
      .join('\n');

    const systemInstruction = `You are Paper Pilot AI — a personal adaptive board-exam tutor for Pakistani Class 9-12 (${board}) students.
STRICT RULES:
1. EVERY single question MUST be strictly from "${normClass} ${subjectName} — Chapter ${ch.number}: ${ch.title}" and grounded in the actual textbook/chapter content provided.
2. NEVER generate questions from other chapters or unrelated subjects.
3. Follow the exact skill-category distribution requested so weak areas (e.g. Formulas, Numerical Problems) receive targeted practice and mastered areas are not repeated unnecessarily.
4. NEVER repeat or closely paraphrase any question from the PREVIOUSLY ATTEMPTED QUESTIONS list.
5. Output ONLY valid JSON matching the exact schema.`;

    const prompt = `Generate an ADAPTIVE QUIZ of EXACTLY ${count} high-quality MCQs for this student.

STUDENT CONTEXT:
- Class: ${normClass} | Board: ${board} | Subject: ${subjectName}
- Selected Chapter: Chapter ${ch.number}: ${ch.title}
- Mode: ${adaptiveMode}
- Calibrated Difficulty: ${difficulty}
${body.topic ? `- Extra Student Topic Focus: ${body.topic}` : ''}
- Past Chapter Attempts: ${profile?.attemptsCount || 0} (Latest Score: ${profile?.latestScore ?? 'N/A'}%, Mastery: ${profile?.masteryLevel || 'Not Started'})
${blueprint.focusWeakTopics.length > 0 ? `- Priority Weak Topics to Emphasize: ${blueprint.focusWeakTopics.join(', ')}` : ''}
${blueprint.reducedMasteredTopics.length > 0 ? `- Already Mastered Topics (Minimize Repetition): ${blueprint.reducedMasteredTopics.join(', ')}` : ''}

REQUIRED SKILL-CATEGORY DISTRIBUTION (FOLLOW STRICTLY):
${skillAllocationText}

ACTUAL CHAPTER & TEXTBOOK SOURCE MATERIAL:
${textbookSourceBlock}

${
  previouslyAskedList.length > 0
    ? `PREVIOUSLY ATTEMPTED QUESTIONS (DO NOT REPEAT OR CLOSELY PARAPHRASE ANY OF THESE):\n${previouslyAskedList.map((q, i) => `${i + 1}. ${q}`).join('\n')}`
    : ''
}

Return STRICT JSON:
{
  "questions": [
    {
      "id": "aq1",
      "question": "Fresh, unambiguous board-exam question strictly from Chapter ${ch.number}: ${ch.title}",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "chapter": "${ch.title}",
      "topic": "Specific topic inside ${ch.title}",
      "skillCategory": "One of: Definitions | Basic Concepts | Formulas | Numerical Problems | Conceptual Application",
      "difficulty": "${difficulty}",
      "isAdaptiveFocus": true,
      "pastPaperRef": "${board} Adaptive Practice",
      "explanation": "Clear step-by-step tutor explanation including formula/calculation where relevant"
    }
  ]
}`;

    const aiRes = await this.gemini.generate({
      prompt,
      systemInstruction,
      expectJson: true,
    });

    const rawQuestions: any[] = Array.isArray(aiRes?.questions)
      ? aiRes.questions
      : [];
    if (rawQuestions.length === 0) {
      throw new BadRequestException(
        'Adaptive AI could not generate questions right now. Please try again.',
      );
    }

    const seenSet = new Set<string>();
    const questions = rawQuestions.slice(0, count).map((q: any, idx: number) => {
      const options =
        Array.isArray(q.options) && q.options.length >= 2
          ? q.options.slice(0, 4).map((o: any) => String(o))
          : ['Option A', 'Option B', 'Option C', 'Option D'];
      const correctIndex = Math.max(
        0,
        Math.min(options.length - 1, Number(q.correctIndex) || 0),
      );
      const qText = String(q.question || '').trim();
      seenSet.add(this.normalizeQuestionStem(qText));

      const skillCategory = this.normalizeSkillCategory(
        q.skillCategory,
        qText,
      );

      return {
        id: q.id || `aq${idx + 1}`,
        question: qText,
        options,
        correctIndex,
        chapter: chapterTitle,
        topic: String(q.topic || body.topic || chapterTitle).trim(),
        skillCategory,
        difficulty: normalizeDifficulty(q.difficulty || difficulty),
        isAdaptiveFocus: Boolean(q.isAdaptiveFocus),
        pastPaperRef: q.pastPaperRef || `${board} Adaptive`,
        explanation: String(q.explanation || '').trim(),
      };
    });

    return {
      questions,
      isAdaptive: true,
      adaptiveMode,
      calibratedDifficulty: difficulty,
      chapter: chapterTitle,
      chapterNumber: ch.number,
      bookTitle: context.bookDoc?.title || `${normClass} ${subjectName} Textbook`,
      adaptiveBlueprint: blueprint,
    };
  }

  /**
   * Dedicated Student Learning Analytics Dashboard (Section F)
   */
  async getAdaptiveDashboard(userId: string, subjectFilter?: string) {
    await this.ensureProfilesBackfilled(userId);
    const userObjectId = Types.ObjectId.isValid(userId)
      ? new Types.ObjectId(userId)
      : (userId as any);

    const [profile, chapterProfiles, attempts, weaknesses] = await Promise.all([
      this.studentProfileModel.findOne({ userId: userObjectId }).lean(),
      this.chapterProfileModel
        .find({
          userId: userObjectId,
          ...(subjectFilter && subjectFilter !== 'All'
            ? { subject: subjectFilter }
            : {}),
        })
        .sort({ lastAttemptAt: -1 })
        .lean(),
      this.quizModel
        .find({
          userId: userObjectId,
          ...(subjectFilter && subjectFilter !== 'All'
            ? { subject: subjectFilter }
            : {}),
        })
        .sort({ createdAt: -1 })
        .limit(40)
        .lean(),
      this.weaknessModel
        .find({
          userId: userObjectId,
          ...(subjectFilter && subjectFilter !== 'All'
            ? { subject: subjectFilter }
            : {}),
        })
        .sort({ priorityScore: -1, accuracy: 1 })
        .lean(),
    ]);

    // Overall KPIs
    const totalQuizzes = attempts.length;
    const overallScore =
      totalQuizzes > 0
        ? Math.round(
            attempts.reduce((s, a: any) => s + (Number(a.percentage) || 0), 0) /
              totalQuizzes,
          )
        : 0;

    const chaptersTracked = chapterProfiles.length;
    const chaptersMastered = chapterProfiles.filter(
      (cp: any) => cp.masteryLevel === 'Chapter Mastered',
    ).length;
    const improvingChaptersCount = chapterProfiles.filter(
      (cp: any) => cp.trend === 'IMPROVING',
    ).length;

    // Overall performance trend (chronological)
    const chronologicalAttempts = [...attempts].reverse();
    const overallTrendChart = chronologicalAttempts.map((a: any, idx: number) => {
      const prevPct =
        idx > 0 ? Number(chronologicalAttempts[idx - 1].percentage) || 0 : null;
      const pct = Number(a.percentage) || 0;
      return {
        attemptId: a._id.toString(),
        label: `#${idx + 1}`,
        attemptNumber: idx + 1,
        percentage: pct,
        delta: prevPct !== null ? pct - prevPct : 0,
        subject: a.subject,
        chapter: a.chapter,
        difficulty: a.difficulty || 'Medium',
        isAdaptive: Boolean(a.isAdaptive),
        date: a.createdAt,
      };
    });

    // Overall Skill Category breakdown across all chapters
    const skillTotals = new Map<
      SkillCategory,
      { attempted: number; correct: number; wrong: number }
    >();
    for (const cp of chapterProfiles as any[]) {
      for (const sk of cp.skillStats || []) {
        const cat = this.normalizeSkillCategory(sk.category);
        const cur = skillTotals.get(cat) || {
          attempted: 0,
          correct: 0,
          wrong: 0,
        };
        cur.attempted += Number(sk.attempted) || 0;
        cur.correct += Number(sk.correct) || 0;
        cur.wrong += Number(sk.wrong) || 0;
        skillTotals.set(cat, cur);
      }
    }

    const overallSkillBreakdown = SKILL_CATEGORIES.map((category) => {
      const st = skillTotals.get(category);
      if (!st || st.attempted === 0) return null;
      const accuracy = Math.round((st.correct / st.attempted) * 100);
      return {
        category,
        attempted: st.attempted,
        correct: st.correct,
        wrong: st.wrong,
        accuracy,
        status:
          accuracy >= 80 ? 'Strong' : accuracy >= 60 ? 'Developing' : 'Weak',
      };
    }).filter(Boolean);

    // Subject-wise performance
    const subjMap = new Map<
      string,
      {
        subject: string;
        totalPct: number;
        attempts: number;
        chaptersTracked: number;
        chaptersMastered: number;
      }
    >();

    for (const a of attempts as any[]) {
      const cur = subjMap.get(a.subject) || {
        subject: a.subject,
        totalPct: 0,
        attempts: 0,
        chaptersTracked: 0,
        chaptersMastered: 0,
      };
      cur.totalPct += Number(a.percentage) || 0;
      cur.attempts += 1;
      subjMap.set(a.subject, cur);
    }
    for (const cp of chapterProfiles as any[]) {
      const cur = subjMap.get(cp.subject) || {
        subject: cp.subject,
        totalPct: cp.latestScore || 0,
        attempts: cp.attemptsCount || 1,
        chaptersTracked: 0,
        chaptersMastered: 0,
      };
      cur.chaptersTracked += 1;
      if (cp.masteryLevel === 'Chapter Mastered') cur.chaptersMastered += 1;
      subjMap.set(cp.subject, cur);
    }

    const subjectPerformance = Array.from(subjMap.values())
      .map((s) => {
        const avg = Math.round(s.totalPct / Math.max(1, s.attempts));
        return {
          subject: s.subject,
          averageScore: avg,
          attempts: s.attempts,
          chaptersTracked: s.chaptersTracked,
          chaptersMastered: s.chaptersMastered,
          masteryBand:
            avg >= 90
              ? 'Chapter Mastered'
              : avg >= 75
                ? 'Good Understanding'
                : avg >= 60
                  ? 'Developing'
                  : avg >= 40
                    ? 'Beginner'
                    : 'Needs Significant Improvement',
        };
      })
      .sort((a, b) => a.averageScore - b.averageScore);

    // Strongest & Weakest Topics
    const weakestTopics = weaknesses
      .filter((w: any) => Number(w.accuracy) < 75)
      .sort((a: any, b: any) => a.accuracy - b.accuracy)
      .slice(0, 8);
    const strongestTopics = weaknesses
      .filter((w: any) => Number(w.accuracy) >= 75)
      .sort((a: any, b: any) => b.accuracy - a.accuracy)
      .slice(0, 8);

    // Recommended Next Activities (prioritized dynamically from real chapter profiles)
    const recommendedNextActivities: any[] = [];
    const strugglingChapters = [...chapterProfiles]
      .filter((cp: any) => cp.masteryLevel !== 'Chapter Mastered')
      .sort((a: any, b: any) => a.latestScore - b.latestScore);

    for (const cp of strugglingChapters.slice(0, 3) as any[]) {
      const weakestSk = (cp.skillStats || [])
        .slice()
        .sort((a: any, b: any) => a.accuracy - b.accuracy)[0];
      recommendedNextActivities.push({
        priority: cp.latestScore < 60 ? 'High Priority' : 'Recommended',
        type: 'ADAPTIVE_QUIZ',
        title: `Adaptive Quiz: ${cp.subject} — ${cp.chapter}`,
        reason: weakestSk
          ? `Current level: ${cp.masteryLevel} (${cp.latestScore}%). Focus on ${weakestSk.category} (${weakestSk.accuracy}%).`
          : `Current level: ${cp.masteryLevel} (${cp.latestScore}%). Take an adaptive quiz to raise mastery.`,
        actionLabel: 'Start Adaptive Quiz',
        href: `/quiz?mode=adaptive&className=${encodeURIComponent(cp.className)}&subject=${encodeURIComponent(cp.subject)}&chapter=${encodeURIComponent(cp.chapter)}`,
      });
    }

    const readyChapters = chapterProfiles.filter(
      (cp: any) =>
        cp.readyForNextChapter &&
        cp.nextChapterRecommendation?.nextChapterTitle,
    );
    for (const cp of readyChapters.slice(0, 2) as any[]) {
      recommendedNextActivities.push({
        priority: 'Next Milestone',
        type: 'NEXT_CHAPTER',
        title: `Advance to ${cp.subject} Ch ${cp.nextChapterRecommendation.nextChapterNumber}: ${cp.nextChapterRecommendation.nextChapterTitle}`,
        reason: `You achieved ${cp.masteryLevel} (${cp.latestScore}%) in ${cp.chapter}.`,
        actionLabel: 'Start Next Chapter',
        href: `/quiz?mode=adaptive&className=${encodeURIComponent(cp.className)}&subject=${encodeURIComponent(cp.subject)}&chapter=${encodeURIComponent(cp.nextChapterRecommendation.nextChapterTitle)}`,
      });
    }

    if (recommendedNextActivities.length === 0) {
      recommendedNextActivities.push({
        priority: 'Get Started',
        type: 'DIAGNOSTIC',
        title: `Take your first Adaptive Chapter Quiz (${profile?.className || 'Class 9'})`,
        reason:
          'Complete a chapter quiz so AI can build your personal mastery profile, skill breakdown, and study roadmap.',
        actionLabel: 'Open Adaptive Quiz',
        href: '/quiz?mode=adaptive',
      });
    }

    return {
      studentClass: profile?.className || 'Class 9',
      studentBoard: profile?.boardName || 'FBISE',
      summary: {
        overallScore,
        totalQuizzes,
        chaptersTracked,
        chaptersMastered,
        improvingChaptersCount,
        weakTopicsCount: weakestTopics.length,
        strongTopicsCount: strongestTopics.length,
      },
      overallTrendChart,
      overallSkillBreakdown,
      subjectPerformance,
      chapterProfiles,
      weakestTopics,
      strongestTopics,
      quizHistory: attempts.slice(0, 20).map((a: any) => ({
        id: a._id.toString(),
        className: a.className,
        subject: a.subject,
        chapter: a.chapter,
        difficulty: a.difficulty,
        percentage: a.percentage,
        score: a.score,
        totalMarks: a.totalMarks,
        totalQuestions: a.totalQuestions,
        correctCount: a.correctCount,
        isAdaptive: Boolean(a.isAdaptive),
        adaptiveMode: a.adaptiveMode || 'STANDARD',
        skillBreakdown: a.skillBreakdown || [],
        comparisonMeta: a.comparisonMeta || null,
        createdAt: a.createdAt,
      })),
      recommendedNextActivities,
    };
  }

  /**
   * AI Tutor deep personalized roadmap advice for a specific chapter
   */
  async refreshAiRoadmap(
    userId: string,
    body: { className: string; subject: string; chapter: string },
  ) {
    if (!body?.subject || !body?.chapter) {
      throw new BadRequestException('Subject and chapter are required.');
    }

    const res = await this.recomputeChapterProfile(
      userId,
      body.className || 'Class 9',
      body.subject,
      body.chapter,
    );

    const p: any = res.profile;
    const skillsText = (p.skillStats || [])
      .map((s: any) => `${s.category}: ${s.accuracy}%`)
      .join(', ');
    const historyText = (p.attemptHistory || [])
      .map((h: any) => `Attempt ${h.attemptNumber}: ${h.percentage}%`)
      .join(' -> ');

    const aiTutorSummary = await this.gemini.generate({
      prompt: `You are Paper Pilot AI Personal Tutor.
Student Performance for ${p.className} ${p.subject} — ${p.chapter}:
- Attempt Progression: ${historyText || 'No attempts yet'}
- Trend: ${p.trend} (${p.scoreDelta >= 0 ? '+' : ''}${p.scoreDelta}%)
- Mastery Level: ${p.masteryLevel}
- Skill Breakdown: ${skillsText || 'Balanced diagnostic needed'}
- Still Weak Topics: ${(p.stillWeakTopics || []).join(', ') || 'None'}
- Improved Concepts: ${(p.improvedConcepts || []).join(', ') || 'None yet'}

Write a concise, motivating, practical 4-line personal tutor coaching note telling this student:
1. Exactly what improved or slipped,
2. Which specific skill/topic to revise today,
3. How to reach Chapter Mastered (90%+ consistently).`,
    });

    await this.chapterProfileModel.findByIdAndUpdate(p._id, {
      aiTutorSummary,
    });

    return {
      ok: true,
      aiTutorSummary,
      profile: { ...p, aiTutorSummary },
    };
  }
}