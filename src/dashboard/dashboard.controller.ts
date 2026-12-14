import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { JwtAuthGuard } from '../auth/guards';
import { classifyLearningLevel } from '../ai/syllabus-paper.service';
import {
  StudentProfile,
  StudentProfileDocument,
  RecordedLecture,
  RecordedLectureDocument,
  LectureProgress,
  LectureProgressDocument,
  QuizAttempt,
  QuizAttemptDocument,
  PaperAnalysis,
  PaperAnalysisDocument,
  WeaknessReport,
  WeaknessReportDocument,
  GeneratedPaper,
  GeneratedPaperDocument,
} from '../schemas/schemas';

@UseGuards(JwtAuthGuard)
@Controller('dashboard')
export class DashboardController {
  constructor(
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
    @InjectModel(RecordedLecture.name)
    private lectureModel: Model<RecordedLectureDocument>,
    @InjectModel(LectureProgress.name)
    private progressModel: Model<LectureProgressDocument>,
    @InjectModel(QuizAttempt.name) private quizModel: Model<QuizAttemptDocument>,
    @InjectModel(PaperAnalysis.name)
    private analysisModel: Model<PaperAnalysisDocument>,
    @InjectModel(WeaknessReport.name)
    private weaknessModel: Model<WeaknessReportDocument>,
    @InjectModel(GeneratedPaper.name)
    private genPaperModel: Model<GeneratedPaperDocument>,
  ) {}

  @Get()
  async getDashboard(@Req() req: any) {
    const userId = req.user.id;

    const [
      profile,
      lectureProgress,
      totalPublishedLectures,
      quizAttempts,
      paperAnalyses,
      topicReports,
      publishedPapers,
      personalizedPapers,
    ] = await Promise.all([
      this.profileModel.findOne({ userId }).lean(),
      this.progressModel
        .find({ userId })
        .populate('lectureId', 'title duration topic')
        .sort({ lastWatchedAt: -1 })
        .lean(),
      this.lectureModel.countDocuments({ isPublished: true }),
      this.quizModel.find({ userId }).sort({ createdAt: -1 }).lean(),
      this.analysisModel.find({ userId }).sort({ createdAt: -1 }).lean(),
      this.weaknessModel
        .find({ userId })
        .sort({ priorityScore: -1, accuracy: 1 })
        .lean(),
      this.genPaperModel
        .find({ isPublished: true, isPersonalized: { $ne: true } })
        .sort({ createdAt: -1 })
        .limit(6)
        .lean(),
      this.genPaperModel
        .find({ userId: new Types.ObjectId(userId) })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
    ]);

    const lecturesWatched = lectureProgress.filter(
      (lp: any) => lp.completed || lp.progressPercent > 0,
    ).length;

    const completedQuizzes = quizAttempts.length;
    const avgQuizScore =
      completedQuizzes > 0
        ? Math.round(
            quizAttempts.reduce((sum, q: any) => sum + (q.percentage || 0), 0) /
              completedQuizzes,
          )
        : 0;
    const learningLevel = classifyLearningLevel(avgQuizScore);

    const lectureRatio =
      totalPublishedLectures > 0
        ? Math.round((lecturesWatched / totalPublishedLectures) * 100)
        : 0;
    const overallProgress =
      completedQuizzes > 0 || lecturesWatched > 0
        ? Math.round(
            totalPublishedLectures > 0
              ? (lectureRatio + avgQuizScore) / 2
              : avgQuizScore,
          )
        : 0;

    const strongTopics = topicReports.filter((w: any) => w.accuracy >= 75);
    const weakTopics = topicReports.filter((w: any) => w.accuracy < 75);

    // Chapter-wise performance & improvement tracking from real saved quiz attempts
    const chapterMap = new Map<string, any>();
    const chronological = [...quizAttempts].reverse();
    for (const q of chronological as any[]) {
      const key = `${q.className}::${q.subject}::${q.chapter}`;
      const cur = chapterMap.get(key) || {
        className: q.className,
        subject: q.subject,
        chapter: q.chapter,
        attempts: 0,
        firstScore: q.percentage || 0,
        latestScore: q.percentage || 0,
        bestScore: q.percentage || 0,
        totalPct: 0,
      };
      cur.attempts += 1;
      cur.latestScore = q.percentage || 0;
      cur.bestScore = Math.max(cur.bestScore, q.percentage || 0);
      cur.totalPct += q.percentage || 0;
      chapterMap.set(key, cur);
    }

    const chapterPerformance = Array.from(chapterMap.values())
      .map((c) => ({
        className: c.className,
        subject: c.subject,
        chapter: c.chapter,
        attempts: c.attempts,
        averageScore: Math.round(c.totalPct / c.attempts),
        firstScore: c.firstScore,
        latestScore: c.latestScore,
        bestScore: c.bestScore,
        improvement: c.attempts > 1 ? c.latestScore - c.firstScore : 0,
      }))
      .sort((a, b) => b.attempts - a.attempts);

    // Collect recommended lectures from recent quiz attempts (deduplicated)
    const recLectureMap = new Map<string, any>();
    for (const q of quizAttempts.slice(0, 8) as any[]) {
      for (const lec of q.recommendedLectures || []) {
        if (lec?.youtubeUrl && !recLectureMap.has(lec.youtubeUrl)) {
          recLectureMap.set(lec.youtubeUrl, {
            ...lec,
            subject: q.subject,
            chapter: q.chapter,
          });
        }
      }
    }

    return {
      user: req.user,
      profile: profile || null,
      stats: {
        lecturesWatched,
        totalPublishedLectures,
        completedQuizzes,
        avgQuizScore,
        learningLevel,
        pastPapersAnalyzed: paperAnalyses.length,
        weakTopicsCount: weakTopics.length,
        strongTopicsCount: strongTopics.length,
        personalizedPapersCount: personalizedPapers.length,
        overallProgress,
      },
      recentQuizzes: quizAttempts.slice(0, 6),
      recentLectures: lectureProgress.slice(0, 4),
      recentAnalyses: paperAnalyses.slice(0, 3),
      weakTopics: weakTopics.slice(0, 6),
      strongTopics: strongTopics.slice(0, 6),
      chapterPerformance: chapterPerformance.slice(0, 8),
      recommendedLectures: Array.from(recLectureMap.values()).slice(0, 6),
      publishedPapers,
      personalizedPapers,
    };
  }
}