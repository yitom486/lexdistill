import type { Database } from 'bun:sqlite';
import { SCHEMA_MIGRATIONS } from './migrations/index.js';

export { SCHEMA_MIGRATIONS };

/**
 * Clean v1 baseline SQLite DDL (`v1-clean-baseline`).
 * All tables, constraints, virtual FTS5 tables, triggers, and indexes match `schema.ts`
 * and post-cleanup runtime tables 1-to-1 with zero historical ALTER chains.
 */
export function initSchema(sqlite: Database): void {
  sqlite.run(`
    CREATE TABLE IF NOT EXISTS learner_profiles (
      user_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL DEFAULT '',
      target_language TEXT NOT NULL DEFAULT 'en',
      study_goal TEXT NOT NULL DEFAULT 'CET6',
      learner_level TEXT NOT NULL DEFAULT 'BEGINNER',
      overall_level TEXT NOT NULL DEFAULT 'B1',
      overall_proficiency REAL NOT NULL DEFAULT 0,
      streak_days INTEGER NOT NULL DEFAULT 0,
      max_streak_days INTEGER NOT NULL DEFAULT 0,
      last_active_date TEXT,
      retention_rate REAL NOT NULL DEFAULT 0.85,
      daily_goal_quizzes INTEGER NOT NULL DEFAULT 5,
      daily_goal_cards INTEGER NOT NULL DEFAULT 10,
      daily_goal_new_words INTEGER NOT NULL DEFAULT 10,
      word_level_filter_json TEXT,
      total_study_minutes INTEGER NOT NULL DEFAULT 0,
      total_cards_reviewed INTEGER NOT NULL DEFAULT 0,
      total_quizzes_answered INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS learner_language_profiles (
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      study_goal TEXT NOT NULL DEFAULT 'CET6',
      learner_level TEXT NOT NULL DEFAULT 'BEGINNER',
      overall_level TEXT NOT NULL DEFAULT 'B1',
      overall_proficiency REAL NOT NULL DEFAULT 0,
      streak_days INTEGER NOT NULL DEFAULT 0,
      max_streak_days INTEGER NOT NULL DEFAULT 0,
      last_active_date TEXT,
      retention_rate REAL NOT NULL DEFAULT 0.85,
      daily_goal_quizzes INTEGER NOT NULL DEFAULT 5,
      daily_goal_cards INTEGER NOT NULL DEFAULT 10,
      daily_goal_new_words INTEGER NOT NULL DEFAULT 10,
      word_level_filter_json TEXT,
      total_study_minutes INTEGER NOT NULL DEFAULT 0,
      total_cards_reviewed INTEGER NOT NULL DEFAULT 0,
      total_quizzes_answered INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, language)
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'ja',
      content TEXT NOT NULL,
      ast_json TEXT,
      chapters_json TEXT,
      source_fingerprint TEXT,
      topic TEXT,
      difficulty INTEGER,
      source_url TEXT,
      source_publisher TEXT,
      exam_tag TEXT,
      source_kind_detail TEXT,
      fetch_status TEXT,
      news_publisher TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_documents_user ON documents(user_id, source_kind);

    CREATE TABLE IF NOT EXISTS annotations (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      quote TEXT NOT NULL,
      note TEXT,
      start_offset INTEGER NOT NULL DEFAULT 0,
      end_offset INTEGER NOT NULL DEFAULT 0,
      page_number INTEGER,
      created_by TEXT NOT NULL DEFAULT 'USER',
      flashcard_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_annotations_doc_user ON annotations(document_id, user_id);

    CREATE TABLE IF NOT EXISTS quiz_questions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default_user',
      language TEXT NOT NULL DEFAULT 'ja',
      type TEXT NOT NULL,
      category TEXT NOT NULL,
      prompt TEXT NOT NULL,
      content TEXT NOT NULL,
      options TEXT,
      chunks TEXT,
      correct_answer TEXT NOT NULL,
      explanation TEXT NOT NULL,
      tested_skill_id TEXT NOT NULL,
      difficulty INTEGER NOT NULL DEFAULT 3,
      extras_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_quiz_questions_user ON quiz_questions(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_quiz_questions_user_lang ON quiz_questions(user_id, language, created_at);

    CREATE TABLE IF NOT EXISTS quiz_attempts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'ja',
      question_id TEXT NOT NULL,
      user_answer TEXT NOT NULL,
      is_correct INTEGER NOT NULL,
      score REAL NOT NULL,
      time_spent_ms INTEGER NOT NULL,
      tested_skill_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      source_attempt_id TEXT,
      document_id TEXT,
      chapter_id TEXT,
      difficulty_tier INTEGER,
      max_score REAL,
      submission_kind TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_quiz_source_attempt ON quiz_attempts(source_attempt_id);

    CREATE TABLE IF NOT EXISTS mistakes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'ja',
      question_id TEXT NOT NULL,
      question TEXT NOT NULL,
      last_user_submission TEXT NOT NULL,
      last_grading TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      last_retried_at TEXT,
      retry_count INTEGER NOT NULL,
      consecutive_correct INTEGER NOT NULL,
      is_resolved INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mistakes_user_lang_resolved
      ON mistakes(user_id, language, is_resolved);

    CREATE TABLE IF NOT EXISTS skill_metrics (
      user_id TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'ja',
      dimension TEXT NOT NULL,
      name TEXT NOT NULL,
      proficiency REAL NOT NULL,
      total_attempts INTEGER NOT NULL,
      correct_attempts INTEGER NOT NULL,
      consecutive_errors INTEGER NOT NULL,
      status TEXT NOT NULL,
      last_practiced_at TEXT,
      PRIMARY KEY (user_id, skill_id)
    );

    CREATE TABLE IF NOT EXISTS study_activity_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      activity_date TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'ja',
      quizzes_count INTEGER NOT NULL DEFAULT 0,
      cards_reviewed_count INTEGER NOT NULL DEFAULT 0,
      listening_minutes INTEGER NOT NULL DEFAULT 0,
      mistakes_resolved_count INTEGER NOT NULL DEFAULT 0,
      reading_count INTEGER NOT NULL DEFAULT 0,
      kana_count INTEGER NOT NULL DEFAULT 0,
      hangul_count INTEGER NOT NULL DEFAULT 0,
      is_goal_completed INTEGER NOT NULL DEFAULT 0,
      intensity_level INTEGER NOT NULL DEFAULT 0,
      is_overtime_burst INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_activity_user_date
      ON study_activity_logs(user_id, activity_date);
    CREATE INDEX IF NOT EXISTS idx_activity_user_date_lang
      ON study_activity_logs(user_id, activity_date, language);

    CREATE TABLE IF NOT EXISTS curriculum_kana (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      hiragana TEXT NOT NULL,
      katakana TEXT NOT NULL,
      romaji TEXT NOT NULL,
      row TEXT NOT NULL,
      col TEXT NOT NULL,
      mnemonic TEXT,
      learning_guide_json TEXT,
      audio_text TEXT NOT NULL,
      sort_order INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_kana_type ON curriculum_kana(type, sort_order);

    CREATE TABLE IF NOT EXISTS curriculum_hangul (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      jamo TEXT NOT NULL,
      name TEXT NOT NULL,
      romanization TEXT NOT NULL,
      row TEXT NOT NULL,
      col TEXT NOT NULL,
      mnemonic TEXT,
      audio_text TEXT NOT NULL,
      sort_order INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hangul_type ON curriculum_hangul(type, sort_order);

    CREATE TABLE IF NOT EXISTS dictionary_sources (
      id TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      provider TEXT NOT NULL,
      version TEXT NOT NULL,
      source_url TEXT NOT NULL,
      license_name TEXT NOT NULL,
      license_url TEXT NOT NULL,
      attribution TEXT NOT NULL,
      entry_count INTEGER NOT NULL DEFAULT 0,
      imported_at TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS local_dictionary_entries (
      id TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      headword TEXT NOT NULL,
      reading TEXT,
      romanization TEXT,
      meanings_json TEXT NOT NULL,
      pronunciation_json TEXT,
      part_of_speech TEXT,
      source_id TEXT,
      source_label TEXT NOT NULL,
      license_note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_local_dictionary_language_headword
      ON local_dictionary_entries(language, headword);
    CREATE INDEX IF NOT EXISTS idx_local_dictionary_language_id
      ON local_dictionary_entries(language, id);

    CREATE VIRTUAL TABLE IF NOT EXISTS local_dictionary_fts USING fts5(
      entry_id UNINDEXED,
      headword,
      reading,
      meanings,
      tokenize = 'unicode61 remove_diacritics 0'
    );
    CREATE TRIGGER IF NOT EXISTS trg_dict_fts_insert AFTER INSERT ON local_dictionary_entries
    BEGIN
      INSERT INTO local_dictionary_fts (entry_id, headword, reading, meanings)
      VALUES (NEW.id, NEW.headword, COALESCE(NEW.reading, ''), NEW.meanings_json);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_dict_fts_delete AFTER DELETE ON local_dictionary_entries
    BEGIN
      DELETE FROM local_dictionary_fts WHERE entry_id = OLD.id;
    END;

    CREATE TABLE IF NOT EXISTS dictionary_term_meta (
      term TEXT NOT NULL,
      reading TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL,
      pitch_json TEXT,
      freq_json TEXT,
      freq_value INTEGER,
      source_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (term, reading, source_id)
    );
    CREATE INDEX IF NOT EXISTS idx_dictionary_term_meta_term_lang
      ON dictionary_term_meta(term, language);

    CREATE TABLE IF NOT EXISTS dictionary_media (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      path TEXT NOT NULL,
      media_type TEXT NOT NULL,
      file_hash TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dictionary_media_source ON dictionary_media(source_id);
    CREATE INDEX IF NOT EXISTS idx_dictionary_media_hash ON dictionary_media(file_hash);

    CREATE TABLE IF NOT EXISTS dictionary_search_history (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      query TEXT NOT NULL,
      hit_count INTEGER NOT NULL DEFAULT 0,
      top_entry_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dictionary_history_user_lang
      ON dictionary_search_history(user_id, language, created_at);

    CREATE TABLE IF NOT EXISTS learning_content_templates (
      id TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      action TEXT NOT NULL,
      format TEXT,
      skill_id TEXT,
      difficulty INTEGER NOT NULL DEFAULT 2,
      topic TEXT,
      genre TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_content_templates_action_lang
      ON learning_content_templates(action, language, sort_order);

    CREATE TABLE IF NOT EXISTS daily_study_plans (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      plan_date TEXT NOT NULL,
      steps_json TEXT NOT NULL,
      completed_step_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_plans_user_lang_date
      ON daily_study_plans(user_id, language, plan_date);

    CREATE TABLE IF NOT EXISTS practice_plan_templates (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      revision INTEGER NOT NULL DEFAULT 0,
      blocks_json TEXT NOT NULL,
      schedule_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_practice_templates_user_lang
      ON practice_plan_templates(user_id, language, enabled);

    CREATE TABLE IF NOT EXISTS practice_plan_runs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      template_id TEXT,
      template_revision INTEGER,
      blocks_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'IN_PROGRESS',
      started_at TEXT NOT NULL,
      completed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_practice_runs_user_status
      ON practice_plan_runs(user_id, status, created_at);

    CREATE TABLE IF NOT EXISTS practice_item_attempts (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      block_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      user_answer TEXT,
      grading_result_json TEXT,
      time_spent_ms INTEGER,
      submitted_at TEXT,
      graded_at TEXT,
      attempt_no INTEGER NOT NULL DEFAULT 1,
      previous_attempt_id TEXT,
      submission_kind TEXT,
      question_snapshot_json TEXT,
      grading_run_id TEXT,
      grading_error_code TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_practice_attempts_run
      ON practice_item_attempts(run_id, block_id, status);

    CREATE TABLE IF NOT EXISTS practice_collections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'ja',
      title TEXT NOT NULL,
      intent TEXT NOT NULL DEFAULT 'GENERATE_QUIZ',
      layout_hint TEXT,
      source_ref TEXT,
      plan_run_id TEXT,
      block_id TEXT,
      grading_mode TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_practice_collections_user
      ON practice_collections(user_id, created_at);

    CREATE TABLE IF NOT EXISTS practice_items (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'ja',
      collection_id TEXT NOT NULL,
      question_json TEXT NOT NULL,
      skill_ids TEXT,
      source_ref TEXT,
      passage_document_id TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      collected_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_practice_items_collection
      ON practice_items(collection_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_practice_items_user
      ON practice_items(user_id, collected_at);

    CREATE TABLE IF NOT EXISTS document_imports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      filename TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'processing',
      document_id TEXT,
      lessons INTEGER,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_document_imports_user
      ON document_imports(user_id, created_at);

    CREATE TABLE IF NOT EXISTS anki_settings (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      endpoint TEXT NOT NULL DEFAULT 'http://127.0.0.1:8765',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS anki_card_formats (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      entry_type TEXT NOT NULL DEFAULT 'term',
      deck_name TEXT,
      model_name TEXT,
      fields_json TEXT NOT NULL,
      front_template TEXT NOT NULL,
      back_template TEXT NOT NULL,
      css TEXT NOT NULL,
      template_version INTEGER NOT NULL DEFAULT 1,
      user_modified INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS global_vocabulary (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      word TEXT NOT NULL,
      reading TEXT NOT NULL DEFAULT '',
      meaning TEXT NOT NULL,
      jlpt_level TEXT CHECK(jlpt_level IS NULL OR jlpt_level IN ('N5','N4','N3','N2','N1')),
      level_source TEXT CHECK(level_source IS NULL OR level_source = 'MODEL_ESTIMATE'),
      created_at TEXT NOT NULL,
      learning_json TEXT,
      learning_version INTEGER NOT NULL DEFAULT 0,
      learning_updated_at TEXT,
      learning_session_id TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_global_vocabulary_identity
      ON global_vocabulary(user_id, language, word, reading);

    CREATE TABLE IF NOT EXISTS flashcards (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'ja',
      type TEXT NOT NULL,
      front TEXT NOT NULL,
      back TEXT NOT NULL,
      phonetic TEXT,
      audio_url TEXT,
      source_entry_id TEXT,
      vocabulary_id TEXT REFERENCES global_vocabulary(id),
      part_of_speech TEXT,
      examples_json TEXT NOT NULL DEFAULT '[]',
      tags TEXT NOT NULL,
      fsrs TEXT NOT NULL,
      studied_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_flashcards_user_lang ON flashcards(user_id, language);
    CREATE INDEX IF NOT EXISTS idx_flashcards_user_source_entry ON flashcards(user_id, source_entry_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_flashcards_user_vocabulary
      ON flashcards(user_id, vocabulary_id)
      WHERE vocabulary_id IS NOT NULL AND type = 'VOCABULARY';

    CREATE TABLE IF NOT EXISTS encountered_terms (
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      term_key TEXT NOT NULL,
      headword TEXT NOT NULL,
      reading TEXT,
      status TEXT NOT NULL DEFAULT 'new',
      exposure_count INTEGER NOT NULL DEFAULT 1,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      flashcard_id TEXT,
      lookup_count INTEGER NOT NULL DEFAULT 0,
      read_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, language, term_key)
    );
    CREATE INDEX IF NOT EXISTS idx_encountered_terms_user_lang
      ON encountered_terms(user_id, language, last_seen_at);

    CREATE TABLE IF NOT EXISTS card_drafts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      term_key TEXT NOT NULL,
      headword TEXT NOT NULL,
      reading TEXT,
      meanings_json TEXT NOT NULL,
      part_of_speech TEXT,
      source TEXT NOT NULL,
      source_ref TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      edited_fields_json TEXT NOT NULL DEFAULT '[]',
      flashcard_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'word',
      card_type TEXT,
      selection_context_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_card_drafts_user_lang_status
      ON card_drafts(user_id, language, status, updated_at);

    CREATE TABLE IF NOT EXISTS reading_positions (
      user_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      locator TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, document_id)
    );

    CREATE TABLE IF NOT EXISTS kana_practice_states (
      user_id TEXT NOT NULL,
      kana_id TEXT NOT NULL,
      script_type TEXT NOT NULL,
      fsrs_json TEXT NOT NULL,
      consecutive_errors INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, kana_id, script_type)
    );
    CREATE INDEX IF NOT EXISTS idx_kana_practice_states_user_script
      ON kana_practice_states(user_id, script_type, updated_at);

    CREATE TABLE IF NOT EXISTS term_examples (
      id TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      term_key TEXT NOT NULL,
      headword TEXT NOT NULL,
      sentence TEXT NOT NULL,
      translation TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'ai',
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_term_examples_unique
      ON term_examples(language, term_key, sentence);

    CREATE TABLE IF NOT EXISTS term_occurrences (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      term_key TEXT NOT NULL,
      source TEXT NOT NULL,
      document_id TEXT,
      quote TEXT,
      created_at TEXT NOT NULL,
      segment_id TEXT,
      lesson_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_term_occurrences_user_term
      ON term_occurrences(user_id, language, term_key, created_at);

    CREATE TABLE IF NOT EXISTS curriculum_lessons (
      id TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      min_level TEXT NOT NULL DEFAULT 'NOVICE',
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      body_json TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_lessons_lang ON curriculum_lessons(language, sort_order);

    CREATE TABLE IF NOT EXISTS unit_progress (
      user_id TEXT NOT NULL,
      unit_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'mastered',
      evidence_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, unit_id)
    );

    CREATE TABLE IF NOT EXISTS lesson_progress (
      user_id TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      PRIMARY KEY (user_id, skill_id)
    );

    CREATE TABLE IF NOT EXISTS placement_exams (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      target_level TEXT NOT NULL,
      run_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      accuracy REAL,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      blueprint_version TEXT,
      blueprint_json TEXT,
      subscores_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_placement_user_lang
      ON placement_exams(user_id, language, created_at);

    CREATE TABLE IF NOT EXISTS seed_materialization (
      document_id TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      materializer_version INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS review_schedule_events (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      card_id TEXT NOT NULL,
      language TEXT NOT NULL,
      algorithm_id TEXT NOT NULL,
      algorithm_version TEXT NOT NULL,
      rating TEXT NOT NULL,
      input_state_json TEXT NOT NULL,
      output_state_json TEXT NOT NULL,
      evaluated_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_review_schedule_card_time
      ON review_schedule_events(card_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_review_schedule_user_card_time
      ON review_schedule_events(user_id, card_id, created_at);

    CREATE TABLE IF NOT EXISTS content_segments (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      lesson_id TEXT NOT NULL DEFAULT '',
      ord INTEGER NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      start_offset INTEGER,
      end_offset INTEGER,
      hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_content_segments_scope
      ON content_segments(document_id, lesson_id, ord);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_content_segments_hash
      ON content_segments(hash);
    CREATE INDEX IF NOT EXISTS idx_content_segments_doc
      ON content_segments(document_id, lesson_id, ord);

    CREATE TABLE IF NOT EXISTS content_sources (
      id TEXT PRIMARY KEY,
      format TEXT NOT NULL,
      origin TEXT NOT NULL,
      origin_ref TEXT NOT NULL DEFAULT '',
      display_name TEXT NOT NULL,
      license TEXT,
      attribution TEXT,
      capabilities_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_content_sources_identity
      ON content_sources(format, origin, origin_ref);

    CREATE TABLE IF NOT EXISTS selection_contexts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      document_id TEXT,
      segment_id TEXT,
      surface TEXT NOT NULL,
      normalized_text TEXT NOT NULL,
      start_offset INTEGER,
      end_offset INTEGER,
      surrounding_text TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_selection_ctx_user
      ON selection_contexts(user_id, language, created_at);

    CREATE TABLE IF NOT EXISTS ai_artifact_runs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      input_snapshot_hash TEXT NOT NULL,
      adapter TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      schema_version TEXT NOT NULL,
      status TEXT NOT NULL,
      error_code TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ai_artifact_action_time
      ON ai_artifact_runs(action, created_at);

    CREATE TABLE IF NOT EXISTS knowledge_points (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      lesson_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'concept',
      ord INTEGER NOT NULL DEFAULT 0,
      concept TEXT NOT NULL,
      explanation_md TEXT NOT NULL DEFAULT '',
      source_refs_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_knowledge_points_lesson
      ON knowledge_points(document_id, lesson_id, ord);

    CREATE TABLE IF NOT EXISTS textbook_vocabulary (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL,
      ord INTEGER NOT NULL,
      vocabulary_id TEXT NOT NULL REFERENCES global_vocabulary(id),
      meaning TEXT NOT NULL,
      part_of_speech TEXT,
      pitch TEXT,
      explanation TEXT,
      examples_json TEXT NOT NULL DEFAULT '[]',
      usage_notes TEXT,
      context_note TEXT,
      source TEXT NOT NULL DEFAULT 'TEXTBOOK',
      learning_json TEXT,
      learning_version INTEGER NOT NULL DEFAULT 0,
      learning_updated_at TEXT,
      learning_session_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_textbook_vocabulary_chapter
      ON textbook_vocabulary(document_id, chapter_id, ord);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_textbook_vocabulary_word
      ON textbook_vocabulary(document_id, chapter_id, vocabulary_id);

    CREATE TABLE IF NOT EXISTS textbook_knowledge (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL,
      ord INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('GRAMMAR','PRONUNCIATION','USAGE')),
      title TEXT NOT NULL,
      explanation TEXT NOT NULL,
      connection TEXT,
      ai_explanation TEXT,
      examples_json TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL CHECK(source IN ('TEXTBOOK','AI'))
    );
    CREATE INDEX IF NOT EXISTS idx_textbook_knowledge_chapter
      ON textbook_knowledge(document_id, chapter_id, ord);

    CREATE TABLE IF NOT EXISTS textbook_articles (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL,
      ord INTEGER NOT NULL,
      title TEXT,
      text TEXT NOT NULL,
      translation TEXT,
      source TEXT NOT NULL CHECK(source IN ('TEXTBOOK','AI'))
    );
    CREATE INDEX IF NOT EXISTS idx_textbook_articles_chapter
      ON textbook_articles(document_id, chapter_id, ord);

    CREATE TABLE IF NOT EXISTS textbook_sentences (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL,
      ord INTEGER NOT NULL,
      text TEXT NOT NULL,
      translation TEXT,
      explanation TEXT,
      speaker TEXT,
      source TEXT NOT NULL CHECK(source IN ('TEXTBOOK','AI'))
    );
    CREATE INDEX IF NOT EXISTS idx_textbook_sentences_chapter
      ON textbook_sentences(document_id, chapter_id, ord);

    CREATE TABLE IF NOT EXISTS textbook_exercise_items (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL,
      ord INTEGER NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('CHOICE','MULTI_CHOICE','FILL_BLANK','TRANSLATION','ORDERING','MATCHING','SHORT_ANSWER','WRITING')),
      prompt TEXT NOT NULL,
      options_json TEXT,
      left_json TEXT,
      right_json TEXT,
      answer_json TEXT,
      explanation TEXT,
      difficulty_tier INTEGER CHECK(difficulty_tier IS NULL OR (typeof(difficulty_tier)='integer' AND difficulty_tier BETWEEN 1 AND 5)),
      difficulty_reason TEXT,
      grading_notes TEXT,
      source TEXT NOT NULL CHECK(source IN ('TEXTBOOK','AI'))
    );
    CREATE INDEX IF NOT EXISTS idx_textbook_exercises_chapter
      ON textbook_exercise_items(document_id, chapter_id, ord);

    CREATE TABLE IF NOT EXISTS textbook_materials (
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL,
      text TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (document_id, chapter_id)
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS textbook_fts USING fts5(
      surface, reading, gloss, ja, zh,
      document_id UNINDEXED, lesson_id UNINDEXED, kind UNINDEXED, ref UNINDEXED
    );

    CREATE TABLE IF NOT EXISTS generation_tasks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      config_json TEXT NOT NULL CHECK(json_valid(config_json)),
      status TEXT NOT NULL CHECK(status IN ('ACTIVE','COMPLETED','CANCELLED')),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      audio_attempts INTEGER NOT NULL DEFAULT 0 CHECK(audio_attempts>=0),
      blueprint_json TEXT CHECK(blueprint_json IS NULL OR json_valid(blueprint_json)),
      limits_json TEXT CHECK(limits_json IS NULL OR json_valid(limits_json)),
      objective_text TEXT
    );

    CREATE TABLE IF NOT EXISTS bank_materials (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('READING','LISTENING')),
      fingerprint TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, language, fingerprint),
      UNIQUE(id, type),
      UNIQUE(id, user_id)
    );

    CREATE TABLE IF NOT EXISTS bank_reading_materials (
      material_id TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'READING' CHECK(type='READING'),
      content_json TEXT NOT NULL CHECK(json_valid(content_json)),
      FOREIGN KEY(material_id, type) REFERENCES bank_materials(id, type) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bank_listening_materials (
      material_id TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'LISTENING' CHECK(type='LISTENING'),
      content_json TEXT NOT NULL CHECK(json_valid(content_json)),
      FOREIGN KEY(material_id, type) REFERENCES bank_materials(id, type) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bank_questions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      language TEXT NOT NULL,
      category TEXT NOT NULL,
      answer_type TEXT NOT NULL CHECK(answer_type IN
        ('MULTIPLE_CHOICE','FILL_BLANK','REORDER','SHORT_ANSWER','TRANSLATION','WRITING','LEGACY')),
      target_level TEXT,
      difficulty_tier INTEGER CHECK(difficulty_tier BETWEEN 1 AND 5),
      difficulty_reason TEXT,
      level_source TEXT NOT NULL CHECK(level_source IN ('AI_ESTIMATE','LEGACY_UNKNOWN')),
      status TEXT NOT NULL CHECK(status IN ('VALIDATED','LEGACY_PENDING')),
      prompt TEXT NOT NULL,
      explanation TEXT NOT NULL,
      skill_ids_json TEXT NOT NULL CHECK(json_valid(skill_ids_json)),
      citations_json TEXT NOT NULL CHECK(json_valid(citations_json)),
      material_id TEXT,
      fingerprint TEXT NOT NULL,
      model_id TEXT,
      prompt_version TEXT,
      legacy_json TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, language, fingerprint),
      UNIQUE(id, answer_type),
      FOREIGN KEY(material_id, user_id) REFERENCES bank_materials(id, user_id)
    );
    CREATE INDEX IF NOT EXISTS bank_questions_pool
      ON bank_questions(user_id, language, status, target_level, category);

    CREATE TABLE IF NOT EXISTS bank_multiple_choice_questions (
      question_id TEXT PRIMARY KEY,
      answer_type TEXT NOT NULL DEFAULT 'MULTIPLE_CHOICE' CHECK(answer_type='MULTIPLE_CHOICE'),
      answer_json TEXT NOT NULL CHECK(json_valid(answer_json)),
      FOREIGN KEY(question_id, answer_type) REFERENCES bank_questions(id, answer_type) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bank_fill_blank_questions (
      question_id TEXT PRIMARY KEY,
      answer_type TEXT NOT NULL DEFAULT 'FILL_BLANK' CHECK(answer_type='FILL_BLANK'),
      answer_json TEXT NOT NULL CHECK(json_valid(answer_json)),
      FOREIGN KEY(question_id, answer_type) REFERENCES bank_questions(id, answer_type) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bank_reorder_questions (
      question_id TEXT PRIMARY KEY,
      answer_type TEXT NOT NULL DEFAULT 'REORDER' CHECK(answer_type='REORDER'),
      answer_json TEXT NOT NULL CHECK(json_valid(answer_json)),
      FOREIGN KEY(question_id, answer_type) REFERENCES bank_questions(id, answer_type) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bank_short_answer_questions (
      question_id TEXT PRIMARY KEY,
      answer_type TEXT NOT NULL DEFAULT 'SHORT_ANSWER' CHECK(answer_type='SHORT_ANSWER'),
      answer_json TEXT NOT NULL CHECK(json_valid(answer_json)),
      FOREIGN KEY(question_id, answer_type) REFERENCES bank_questions(id, answer_type) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bank_translation_questions (
      question_id TEXT PRIMARY KEY,
      answer_type TEXT NOT NULL DEFAULT 'TRANSLATION' CHECK(answer_type='TRANSLATION'),
      answer_json TEXT NOT NULL CHECK(json_valid(answer_json)),
      FOREIGN KEY(question_id, answer_type) REFERENCES bank_questions(id, answer_type) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bank_writing_questions (
      question_id TEXT PRIMARY KEY,
      answer_type TEXT NOT NULL DEFAULT 'WRITING' CHECK(answer_type='WRITING'),
      answer_json TEXT NOT NULL CHECK(json_valid(answer_json)),
      FOREIGN KEY(question_id, answer_type) REFERENCES bank_questions(id, answer_type) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bank_papers (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES generation_tasks(id),
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bank_paper_items (
      paper_id TEXT NOT NULL REFERENCES bank_papers(id),
      ordinal INTEGER NOT NULL,
      question_id TEXT NOT NULL REFERENCES bank_questions(id),
      snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
      PRIMARY KEY(paper_id, ordinal),
      UNIQUE(paper_id, question_id)
    );

    CREATE TABLE IF NOT EXISTS generation_receipts (
      task_id TEXT NOT NULL REFERENCES generation_tasks(id),
      operation TEXT NOT NULL,
      request_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      result_json TEXT NOT NULL CHECK(json_valid(result_json)),
      PRIMARY KEY(task_id, operation, request_key)
    );

    CREATE TABLE IF NOT EXISTS generation_task_questions (
      task_id TEXT NOT NULL REFERENCES generation_tasks(id),
      question_id TEXT NOT NULL REFERENCES bank_questions(id),
      PRIMARY KEY(task_id, question_id)
    );

    CREATE TABLE IF NOT EXISTS bank_audio_assets (
      task_id TEXT NOT NULL REFERENCES generation_tasks(id),
      material_id TEXT NOT NULL REFERENCES bank_materials(id),
      claim_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('RUNNING','READY')),
      mime_type TEXT,
      audio_bytes BLOB,
      created_at TEXT NOT NULL,
      CHECK((status='RUNNING' AND audio_bytes IS NULL) OR (status='READY' AND length(audio_bytes)>0 AND mime_type IS NOT NULL)),
      PRIMARY KEY(task_id, material_id)
    );

    CREATE TABLE IF NOT EXISTS bank_submissions (
      user_id TEXT NOT NULL,
      submission_id TEXT NOT NULL,
      task_id TEXT NOT NULL REFERENCES generation_tasks(id),
      paper_id TEXT NOT NULL REFERENCES bank_papers(id),
      question_id TEXT NOT NULL REFERENCES bank_questions(id),
      answer_type TEXT NOT NULL,
      user_answer TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('SUBMITTED','GRADED','GRADING_FAILED')),
      is_correct INTEGER CHECK(is_correct IS NULL OR is_correct IN (0,1)),
      score REAL CHECK(score IS NULL OR (score>=0 AND score<=1)),
      grading_json TEXT CHECK(grading_json IS NULL OR json_valid(grading_json)),
      grading_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      time_spent_ms INTEGER NOT NULL DEFAULT 0 CHECK(time_spent_ms>=0),
      attempt_id TEXT,
      model TEXT,
      adapter TEXT,
      PRIMARY KEY(user_id, submission_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS bank_submissions_attempt
      ON bank_submissions(attempt_id);
    CREATE INDEX IF NOT EXISTS bank_submissions_question
      ON bank_submissions(user_id, question_id, created_at);
  `);

  ensureDictionaryFts(sqlite);
  runMigrations(sqlite);
}

/**
 * Forward-only versioned migrations starting cleanly from `v1-clean-baseline`.
 */
export function runMigrations(sqlite: Database): { applied: number[] } {
  sqlite.run(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
  const existing = sqlite.query('SELECT version, name FROM schema_migrations').all() as Array<{
    version: number;
    name: string;
  }>;

  if (existing.length === 0) {
    sqlite
      .query('INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, ?, ?)')
      .run('v1-clean-baseline', new Date().toISOString());
  }

  const applied = new Set(
    (sqlite.query('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map(
      (r) => r.version
    )
  );
  const done: number[] = [];

  for (const m of SCHEMA_MIGRATIONS) {
    if (applied.has(m.version)) continue;
    sqlite.run('BEGIN');
    try {
      if (m.statements?.length) {
        for (const stmt of m.statements) {
          sqlite.run(stmt);
        }
      } else if (m.sql.trim()) {
        sqlite.run(m.sql);
      }
      sqlite
        .query('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(m.version, m.name, new Date().toISOString());
      sqlite.run('COMMIT');
      done.push(m.version);
    } catch (e) {
      try {
        sqlite.run('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw e;
    }
  }
  return { applied: done };
}

/**
 * 词典 FTS 自检与回填（initSchema 末尾调用）。
 * - FTS 虚拟表 + 触发器由上方 DDL 常驻；稳态增删自动同步；
 * - 存量库（触发器建成前已有词条）按计数比对触发一次性重建；
 * - FTS5 不可用时静默跳过，查询侧回退 LIKE（读侧永不抛）。
 */
export function ensureDictionaryFts(sqlite: Database): { enabled: boolean; rebuilt: number } {
  let entryCount = 0;
  try {
    entryCount = (
      sqlite.query('SELECT COUNT(*) AS n FROM local_dictionary_entries').get() as { n: number }
    ).n;
  } catch {
    return { enabled: false, rebuilt: 0 };
  }
  let ftsCount = -1;
  try {
    ftsCount = (
      sqlite.query('SELECT COUNT(*) AS n FROM local_dictionary_fts').get() as { n: number }
    ).n;
  } catch {
    return { enabled: false, rebuilt: 0 };
  }
  if (ftsCount === entryCount) return { enabled: true, rebuilt: 0 };
  try {
    sqlite.run('DELETE FROM local_dictionary_fts');
    const rows = sqlite.query(
      'SELECT id, headword, reading, meanings_json FROM local_dictionary_entries'
    ).all() as Array<{ id: string; headword: string; reading: string | null; meanings_json: string }>;
    const insert = sqlite.prepare(
      'INSERT INTO local_dictionary_fts (entry_id, headword, reading, meanings) VALUES (?, ?, ?, ?)'
    );
    const tx = sqlite.transaction((list: typeof rows) => {
      for (const r of list) {
        insert.run(r.id, r.headword, r.reading ?? '', r.meanings_json);
      }
    });
    tx(rows);
    return { enabled: true, rebuilt: rows.length };
  } catch {
    return { enabled: false, rebuilt: 0 };
  }
}
