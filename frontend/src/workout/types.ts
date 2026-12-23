export type SessionStatus = 'in_progress' | 'completed' | 'abandoned';
export type SessionHistoryStatusFilter = SessionStatus | 'all';
export type SessionExerciseStatus = 'pending' | 'completed' | 'skipped';
export type SetType = 'warmup' | 'working' | 'drop' | 'failure';
export type ProgramStatus = 'draft' | 'active' | 'completed' | 'archived';
export type ProgramStatusFilter = ProgramStatus | 'all';
export type WeekType = 'normal' | 'volume' | 'intensity' | 'deload' | 'recovery' | 'custom';
export type ExerciseScope = 'all' | 'system' | 'personal';

export interface MuscleGroup {
  key: string;
  sort_order: number;
}

export interface ExerciseMuscleGroups {
  primary: string[];
  secondary: string[];
}

export interface Exercise {
  id: number;
  name: string;
  description: string | null;
  equipment: string | null;
  movement_type: string | null;
  is_system: boolean;
  muscle_groups: ExerciseMuscleGroups;
  created_at: string;
  updated_at: string;
}

export interface ExerciseList {
  items: Exercise[];
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface TemplateSet {
  id: number;
  set_number: number;
  set_type: SetType | string;
  target_reps_min: number;
  target_reps_max: number;
  target_weight: number | null;
  target_rir: number | null;
  target_rpe: number | null;
  rest_seconds: number | null;
}

export interface TemplateExercise {
  id: number;
  exercise_id: number;
  exercise_name: string | null;
  exercise_is_system: boolean;
  primary_muscle_groups: string[];
  sort_order: number;
  notes: string | null;
  rest_seconds: number;
  sets: TemplateSet[];
}

export interface TemplateSummary {
  id: number;
  name: string;
  description: string | null;
  exercise_count: number;
  planned_sets: number;
  working_sets: number;
  planned_volume: number;
  unknown_weight_sets: number;
  created_at: string;
  updated_at: string;
}

export interface TemplateDetail extends TemplateSummary {
  exercises: TemplateExercise[];
}

export interface TemplateList {
  items: TemplateSummary[];
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface ScheduleSet {
  id: number;
  set_number: number;
  set_type: SetType | string;
  target_reps_min: number;
  target_reps_max: number;
  target_weight: number | null;
  target_rir: number | null;
  target_rpe: number | null;
  rest_seconds: number | null;
}

export interface ScheduleExercise {
  id: number;
  source_template_exercise_id: number | null;
  source_exercise_id: number | null;
  exercise_name: string;
  sort_order: number;
  notes: string | null;
  rest_seconds: number;
  sets: ScheduleSet[];
}

export interface ScheduleEntry {
  id: number;
  day_of_week: number;
  template_id: number | null;
  template_name: string | null;
  title: string | null;
  notes: string | null;
  sort_order: number;
  exercise_count: number;
  planned_sets: number;
  working_sets: number;
  planned_volume: number;
  unknown_weight_sets: number;
}

export interface ScheduleEntryDetail extends ScheduleEntry {
  exercises: ScheduleExercise[];
}

export interface ProgramWeek {
  id: number;
  week_number: number;
  name: string | null;
  week_type: WeekType | string;
  notes: string | null;
  schedule: ScheduleEntry[];
}

export interface ProgramSummary {
  id: number;
  name: string;
  description: string | null;
  goal: string | null;
  duration_weeks: number;
  start_date: string | null;
  status: ProgramStatus | string;
  weeks_count: number;
  created_at: string;
  updated_at: string;
}

export interface ProgramDetail extends ProgramSummary {
  weeks: ProgramWeek[];
}

export interface ProgramList {
  items: ProgramSummary[];
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface ProgramSchedule {
  program_id: number;
  weeks: ProgramWeek[];
}

export interface SessionSet {
  id: number;
  set_number: number;
  set_type: SetType | string;
  target_reps_min: number | null;
  target_reps_max: number | null;
  target_weight: number | null;
  target_rir: number | null;
  target_rpe: number | null;
  actual_reps: number | null;
  actual_weight: number | null;
  actual_rir: number | null;
  actual_rpe: number | null;
  completed: boolean;
  completed_at: string | null;
  rest_seconds: number | null;
  notes: string | null;
}

export interface SessionExercise {
  id: number;
  source_exercise_id: number | null;
  exercise_name: string;
  sort_order: number;
  notes: string | null;
  status: SessionExerciseStatus | string;
  sets: SessionSet[];
}

export interface SessionSummary {
  id: number;
  name: string;
  status: SessionStatus | string;
  program_id: number | null;
  program_week_id: number | null;
  template_id: number | null;
  started_at: string;
  finished_at: string | null;
  duration_seconds: number | null;
  notes: string | null;
  exercise_count: number;
  planned_sets: number;
  working_sets: number;
  completed_sets: number;
  planned_volume: number;
  actual_volume: number;
  unknown_planned_sets: number;
  unknown_actual_sets: number;
  created_at: string;
  updated_at: string;
}

export interface SessionDetail extends SessionSummary {
  exercises: SessionExercise[];
}

export interface SessionList {
  items: SessionSummary[];
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface LatestCompletedSession {
  id: number;
  name: string;
  started_at: string;
  finished_at: string | null;
  duration_seconds: number | null;
}

export interface SessionOverviewSummary {
  completed_sessions: number;
  planned_working_sets: number;
  completed_working_sets: number;
  planned_volume: number;
  actual_volume: number;
  unknown_planned_sets: number;
  unknown_actual_sets: number;
  latest_completed: LatestCompletedSession | null;
}

export interface PreviousSet {
  set_number: number;
  set_type: SetType | string;
  actual_weight: number | null;
  actual_reps: number | null;
  actual_rir: number | null;
  actual_rpe: number | null;
  completed: boolean;
  completed_at: string | null;
}

export interface PreviousExerciseResult {
  exercise_id: number | null;
  previous_session_id: number | null;
  previous_session_name: string | null;
  previous_session_date: string | null;
  sets: PreviousSet[];
}

export interface SessionExercisePreviousResult extends PreviousExerciseResult {
  session_exercise_id: number;
}

export interface SessionPreviousResults {
  session_id: number;
  items: SessionExercisePreviousResult[];
}

export interface UpdateSessionInput {
  name?: string;
  notes?: string | null;
}

export interface ExerciseHistorySet {
  weight: number | null;
  reps: number | null;
}

export interface ExerciseHistoryPoint {
  session_id: number;
  date: string;
  session_name: string;
  max_weight: number | null;
  best_reps: number | null;
  estimated_1rm: number | null;
  total_volume: number | null;
  working_sets: number;
  sets: ExerciseHistorySet[];
}

export interface ExerciseHistory {
  exercise_id: number;
  exercise_name: string;
  points: ExerciseHistoryPoint[];
}

export interface UpdateSessionExerciseInput {
  exercise_id?: number | null;
  name?: string;
  sort_order?: number;
  notes?: string | null;
}

export interface CreateFreeSessionInput {
  client_id: string;
  name?: string | null;
  notes?: string | null;
}

export interface CreateSessionFromTemplateInput {
  client_id: string;
  name?: string | null;
  notes?: string | null;
  program_id?: number | null;
  program_week_id?: number | null;
}

export interface CreateSessionFromScheduleInput {
  client_id: string;
  name?: string | null;
  notes?: string | null;
}

export interface AddSessionExerciseInput {
  operation_key: string;
  exercise_id?: number | null;
  name?: string | null;
  sort_order?: number | null;
  notes?: string | null;
}

export interface AddSessionSetInput {
  operation_key: string;
  set_number?: number | null;
  set_type?: SetType;
  target_reps_min?: number | null;
  target_reps_max?: number | null;
  target_weight?: number | null;
  target_rir?: number | null;
  target_rpe?: number | null;
  actual_reps?: number | null;
  actual_weight?: number | null;
  actual_rir?: number | null;
  actual_rpe?: number | null;
  rest_seconds?: number | null;
  notes?: string | null;
}

/**
 * Only actual performance fields and notes are accepted by
 * PATCH /workouts/sessions/{session_id}/sets/{set_id}.
 */
export interface PatchSessionSetActualInput {
  actual_reps?: number | null;
  actual_weight?: number | null;
  actual_rir?: number | null;
  actual_rpe?: number | null;
  notes?: string | null;
}

export interface CompleteSessionSetInput {
  actual_reps?: number | null;
  actual_weight?: number | null;
  actual_rir?: number | null;
  actual_rpe?: number | null;
}

export interface SessionHistoryFilters {
  status?: SessionHistoryStatusFilter;
  program_id?: number;
  date_from?: string;
  date_to?: string;
  limit?: number;
  offset?: number;
}

export interface ExerciseListFilters {
  search?: string;
  muscle_group?: string;
  equipment?: string;
  scope?: ExerciseScope;
  limit?: number;
  offset?: number;
}

export interface ProgramListFilters {
  status?: ProgramStatusFilter;
  limit?: number;
  offset?: number;
}

export interface TemplateListFilters {
  limit?: number;
  offset?: number;
}

export interface CreateExerciseInput {
  name: string;
  description?: string | null;
  equipment?: string | null;
  movement_type?: string | null;
  primary_muscle_groups?: string[];
  secondary_muscle_groups?: string[];
}

export type UpdateExerciseInput = Partial<CreateExerciseInput>;

export interface CreateTemplateInput {
  name: string;
  description?: string | null;
}

export interface UpdateTemplateInput {
  name?: string;
  description?: string | null;
}

export interface AddTemplateExerciseInput {
  exercise_id: number;
  sort_order?: number | null;
  notes?: string | null;
  rest_seconds?: number;
}

export interface UpdateTemplateExerciseInput {
  sort_order?: number;
  notes?: string | null;
  rest_seconds?: number;
}

export interface AddTemplateSetInput {
  set_number?: number | null;
  set_type?: SetType;
  target_reps_min: number;
  target_reps_max: number;
  target_weight?: number | null;
  target_rir?: number | null;
  target_rpe?: number | null;
  rest_seconds?: number | null;
}

export type UpdateTemplateSetInput = Partial<AddTemplateSetInput>;

export interface CreateProgramInput {
  name: string;
  description?: string | null;
  goal?: string | null;
  duration_weeks: number;
  start_date?: string | null;
}

export type UpdateProgramInput = Partial<CreateProgramInput>;

export interface CreateWeekInput {
  week_number: number;
  name?: string | null;
  week_type?: WeekType;
  notes?: string | null;
}

export type UpdateWeekInput = Partial<CreateWeekInput>;

export interface CopyWeekInput {
  target_week_number?: number | null;
}

export interface SaveScheduleEntryInput {
  day_of_week: number;
  template_id?: number | null;
  title?: string | null;
  notes?: string | null;
  sort_order?: number;
}

export interface SaveScheduleInput {
  entries: SaveScheduleEntryInput[];
}

export interface UpdateScheduleEntryInput {
  title?: string | null;
  notes?: string | null;
  sort_order?: number;
}

export interface AddScheduleExerciseInput {
  exercise_id?: number | null;
  name?: string | null;
  sort_order?: number | null;
  notes?: string | null;
  rest_seconds?: number;
}

export interface UpdateScheduleExerciseInput {
  name?: string;
  sort_order?: number;
  notes?: string | null;
  rest_seconds?: number;
}

export type AddScheduleSetInput = AddTemplateSetInput;
export type UpdateScheduleSetInput = UpdateTemplateSetInput;
