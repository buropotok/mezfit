// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';
import { getBrowserSession, getMe, logoutBrowserSession, type Role } from './api';

const closed = vi.hoisted(() => vi.fn());

vi.mock('./api', async importOriginal => ({
  ...await importOriginal<typeof import('./api')>(),
  getBrowserSession: vi.fn(),
  getMe: vi.fn(),
  logoutBrowserSession: vi.fn(),
}));

function Pass({ children }: { children: ReactNode }) { return <>{children}</>; }
vi.mock('./profile/UserProfileNavigationShell', () => ({
  UserProfileNavigationShell: ({ children, onDestinationChange }: {
    children: ReactNode; onDestinationChange: (destination: 'settings') => void;
  }) => <><button onClick={() => onDestinationChange('settings')}>Настройки</button>{children}</>,
}));
vi.mock('./coach/CoachShell', () => ({ CoachShell: () => <div>Расписание тренера</div> }));
vi.mock('./schedule/TodayPage', () => ({ TodayPage: () => <div>Расписание клиента</div> }));
vi.mock('./settings/SettingsPage', () => ({
  SettingsPage: ({ browserLogout }: { browserLogout?: { onClick: () => void } }) =>
    <button onClick={browserLogout?.onClick}>Выйти из аккаунта</button>,
}));
vi.mock('./data/cloud/CloudConnectionsProvider', () => ({
  CloudConnectionsProvider: ({ browserUserId, children }: { browserUserId: string; children: ReactNode }) => {
    useEffect(() => () => { closed(browserUserId); }, [browserUserId]);
    return <section data-testid="account-db" data-user={browserUserId}>{children}</section>;
  },
}));
vi.mock('./profile/UserProfilePublicationProvider', () => ({ UserProfilePublicationProvider: Pass }));
vi.mock('./exercises/PublicCategoryArtworkProvider', () => ({ PublicCategoryArtworkProvider: Pass }));
vi.mock('./workout/ClientWorkoutContext', () => ({ ClientWorkoutProvider: Pass }));
vi.mock('./client/ClientCoachContext', () => ({
  ClientCoachProvider: Pass, useClientCoach: () => ({ refreshCoaches: vi.fn(), selectedCoach: null }),
}));
vi.mock('./data/cloud/AssignedProgramsProvider', () => ({ AssignedProgramsProvider: Pass }));
vi.mock('./workout/PlannedWorkoutStartContext', () => ({ PlannedWorkoutStartProvider: Pass }));
vi.mock('./workout/WorkoutCompletionContext', () => ({ WorkoutCompletionProvider: Pass }));
vi.mock('./discussions/DiscussionsProvider', () => ({ DiscussionsProvider: Pass }));
vi.mock('./homeScreen/HomeScreenInstallToast', () => ({ HomeScreenInstallToast: () => null }));
vi.mock('./exercises/PublicExerciseMediaPrefetch', () => ({ PublicExerciseMediaPrefetch: () => null }));
vi.mock('./workout/WorkedMuscleAssetsPrefetch', () => ({ WorkedMuscleAssetsPrefetch: () => null }));

afterEach(() => {
  cleanup();
  closed.mockClear();
  vi.clearAllMocks();
});

it.each<{ role: Role; screenName: string; userId: string }>([
  { role: 'client', screenName: 'Расписание клиента', userId: '4503599627370496' },
  { role: 'coach', screenName: 'Расписание тренера', userId: '4503599627370497' },
])('opens the $role workspace using the password session and unmounts it on logout', async ({ role, screenName, userId }) => {
  vi.mocked(getBrowserSession)
    .mockResolvedValueOnce({ userId, telegramUserId: null, role, login: 'example', name: 'example' })
    .mockResolvedValue(null);
  vi.mocked(logoutBrowserSession).mockResolvedValue(undefined);
  render(<App />);

  expect(await screen.findByText(screenName)).toBeTruthy();
  expect(screen.getByTestId('account-db').getAttribute('data-user')).toBe(userId);
  expect(getMe).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Настройки' }));
  fireEvent.click(screen.getByRole('button', { name: 'Выйти из аккаунта' }));
  expect(await screen.findByRole('button', { name: 'Войти' })).toBeTruthy();
  expect(screen.getByLabelText('Логин')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Telegram/ })).toBeNull();
  expect(logoutBrowserSession).toHaveBeenCalledOnce();
  expect(screen.queryByTestId('account-db')).toBeNull();
  expect(closed).toHaveBeenCalledWith(userId);
});
