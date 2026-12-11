import { useQuery } from '@tanstack/react-query';
import { getNetworks, type ClientNetwork } from '@/api';

/** The client networks this device has joined; empty when the service has none. */
export function useNetworks() {
  return useQuery<ClientNetwork[]>({
    queryKey: ['networks'],
    queryFn: () => getNetworks().catch(() => []),
    refetchInterval: 5000,
  });
}
