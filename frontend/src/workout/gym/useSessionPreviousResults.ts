import { useQuery } from '@tanstack/react-query';
import { getSessionPreviousResults } from '../api';
import { workoutKeys } from '../queryKeys';
import type { SessionPreviousResults } from '../types';

export function useSessionPreviousResults(sessionId: number | null | undefined) {
  const validId = typeof sessionId === 'number' && Number.isFinite(sessionId) && sessionId > 0;

  return useQuery<SessionPreviousResults>({
    queryKey: workoutKeys.sessions.previousResults(validId ? sessionId : 0),
    queryFn: ({ signal }) => getSessionPreviousResults(sessionId!, signal),
    enabled: validId,
    retry: false,
    staleTime: 60_000,
  });
}
