import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Profile, ThemePreference } from '@tripmate/core';
import { supabase } from '../../lib/supabase';
import { useUserId } from '../auth/AuthProvider';
import {
  ProfileError,
  completeOnboarding,
  fetchProfile,
  updateProfileDetails,
  updateThemePreference,
  type OnboardingClient,
  type ProfilesClient,
} from './profileService';

/**
 * React hooks over profileService. TanStack Query keeps the profile cached so
 * every screen sees the same data, and refetches it when needed.
 *
 * The single cast below is the only place the real Supabase client meets the
 * small `ProfilesClient` interface the service (and its tests) are written
 * against; the shapes match at runtime.
 */
const client = supabase as unknown as ProfilesClient | null;

export const profileKey = (userId: string | null) => ['profile', userId] as const;

export function useProfile() {
  const userId = useUserId();
  return useQuery<Profile, ProfileError>({
    queryKey: profileKey(userId),
    queryFn: () => fetchProfile(client!, userId!),
    enabled: userId !== null && client !== null,
    staleTime: 60_000,
    // Retry once for connection hiccups only; retrying "not found" or "forbidden" would not help.
    retry: (count, error) => error.kind === 'network' && count < 1,
  });
}

export function useUpdateProfileDetails() {
  const userId = useUserId();
  const queryClient = useQueryClient();
  return useMutation<Profile, ProfileError, unknown>({
    mutationFn: (input) => updateProfileDetails(client!, userId!, input),
    onSuccess: (profile) => queryClient.setQueryData(profileKey(userId), profile),
  });
}

export function useUpdateTheme() {
  const userId = useUserId();
  const queryClient = useQueryClient();
  return useMutation<Profile, ProfileError, ThemePreference>({
    mutationFn: (theme) => updateThemePreference(client!, userId!, theme),
    onSuccess: (profile) => queryClient.setQueryData(profileKey(userId), profile),
  });
}

const onboardingClient = supabase as unknown as OnboardingClient | null;

/** Marks the introduction as finished on the account and updates the cached profile so it is not shown again (also when the server could not be reached: not again this session). */
export function useCompleteOnboarding() {
  const userId = useUserId();
  const queryClient = useQueryClient();
  return async () => {
    queryClient.setQueryData<Profile>(profileKey(userId), (p) => (p ? { ...p, onboardingPending: false } : p));
    if (onboardingClient) await completeOnboarding(onboardingClient);
  };
}
