import type { PdfExamRequest } from '@lexdistill/protocol';
import { pdfProgress } from './pdf-progress.js';
import { recognizeExam } from './pdf-exam.js';
import { blindCheck } from './blind-check.js';
import { coach, coachSnapshot } from './coach.js';
import { changeEvidence, pendingQuestions, reviewQuestion } from './review.js';
import { archive, archivedCatalog, archivedMaterial } from './archive.js';
import { previewMaterial } from './material.js';
import { focusSnapshot } from './focus.js';
import { generateQuestions } from './generation.js';
import { modelStatus, type AssessmentModelHost } from './model-requests.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { syllabusCoverage } from './coverage.js';
import { todayPractice } from './today-practice.js';
import { nextPractice } from './next-practice.js';
import { library } from './library.js';
import { commitFile, previewFile } from './import.js';
import type { FocusTarget, AssessmentModelRequest, ArchiveMaterial, ReadingMaterial, EvidenceChange, CoachRequest, ReviewQuestion, GenerateQuestions, AssessmentSyllabus, AnswerAssessment, OpenAssessment, QuestionFile } from '@lexdistill/protocol';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import type { Scope } from './item-versions.js';
import { readingProfile } from './reading-profile.js';
import { answerPaper, readPaper } from './paper-actions.js';
import { openPaper, paperList } from './papers.js';

export function assessment(deps: RepoDeps, scope: Scope) {
  return {
    coachSnapshot: (paperId: string) => coachSnapshot(deps, scope, paperId),
    coach: (input: CoachRequest, revision: string, host: AssessmentModelHost) => coach(deps, scope, input, revision, host),
    change: (paperId: string, input: EvidenceChange) => changeEvidence(deps, scope, paperId, input),
    pdfProgress: (packet: PdfExamRequest['packet'], total: number) => pdfProgress(deps, scope, packet, total),
    recognizeExam: (input: PdfExamRequest, host: AssessmentModelHost, take: () => string) => recognizeExam(deps, scope, input, host, take),
    blindCheck: (input: AssessmentModelRequest, host: AssessmentModelHost) => blindCheck(deps, scope, input, host),
    pending: () => pendingQuestions(deps, scope),
    review: (request: ReviewQuestion) => reviewQuestion(deps, scope, request),
    requestKey: (id: string) => evidenceHash(scope.userId, scope.language, id),
    status: (id: string) => modelStatus(deps, scope, id),
    archive: (input: ArchiveMaterial) => archive(deps, scope, input),
    archivedCatalog: () => archivedCatalog(deps, scope),
    archivedMaterial: (id: string) => archivedMaterial(deps, scope, id),
    previewMaterial: (input: ReadingMaterial) => previewMaterial(deps, scope, input),
    focusSnapshot: (target: FocusTarget) => focusSnapshot(deps, scope, target),
    generate: (request: GenerateQuestions, host: AssessmentModelHost, revision?: string) =>
      generateQuestions(deps, scope, request, host, revision),
    coverage: (syllabus: AssessmentSyllabus) => syllabusCoverage(deps, scope, syllabus),
    todayPractice: () => deps.sqlite.transaction(() => todayPractice(deps, scope))(),
    nextPractice: () => deps.sqlite.transaction(() => nextPractice(deps, scope))(),
    library: () => library(deps, scope),
    preview: (input: QuestionFile) => previewFile(deps, scope, input),
    commit: (input: QuestionFile, token: string) => commitFile(deps, scope, input, token),
    profile: () => readingProfile(deps, scope),
    list: () => paperList(deps, scope),
    open: (request: OpenAssessment) => readPaper(deps, scope, openPaper(deps, scope, request)),
    read: (id: string) => readPaper(deps, scope, id),
    answer: (id: string, input: AnswerAssessment, action: 'draft' | 'submit') =>
      answerPaper(deps, scope, id, input, action),
  };
}
