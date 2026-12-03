export const LEARNING_SETUP_MESSAGE =
  'Business Brain database setup is incomplete. Ask an administrator to apply migration 044_ai_conversation_learning.sql.';

export function isLearningSchemaMissing(
  error: { code?: string } | null | undefined
) {
  return (
    !!error &&
    ['PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703', '42883'].includes(
      error.code ?? ''
    )
  );
}
