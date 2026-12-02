/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigationShell, useNavigationCalendar, useNavigationFloatingAction, useNavigationSurfaceFloatingAction } from './NavigationShell';
import { GlassSurfaceProvider } from './ui';
import { getUiIconAsset, type UiIconName } from './ui/icons/registry';

vi.mock('./client/ClientCoachSelectorModal', () => ({
  ClientCoachSelectorModal: () => null,
}));

const me = {
  user: {
    id: 1,
    telegramUserId: '1',
    username: null,
    firstName: 'Test',
    lastName: null,
    languageCode: 'ru',
    photoUrl: null,
    isPremium: false,
  },
  roles: ['client' as const],
};

function getPrimaryTabsRoot(container: HTMLElement): ShadowRoot {
  const wrapper = container.querySelector<HTMLElement>('.navigation-primary-tabs > div');
  const host = wrapper?.firstElementChild;
  if (!(host instanceof HTMLElement) || !host.shadowRoot) {
    throw new Error('LiquidGlassIconOnly must expose its production shadow scene');
  }
  return host.shadowRoot;
}

function expectTabIcon(root: ShadowRoot, label: string, iconName: UiIconName) {
  const icon = root.querySelector<HTMLElement>(`[role="tab"][aria-label="${label}"] .tab-icon-outline .ui-icon`);
  expect(icon).not.toBeNull();
  expect(icon?.style.maskImage).toContain(getUiIconAsset(iconName, 'outline'));
}

const programFloatingAction = {
  label: 'Создать программу',
  onClick: vi.fn(),
  content: <span>＋</span>,
};

function ProgramFloatingActionRegistration() {
  useNavigationFloatingAction('programs', programFloatingAction);
  return null;
}

const surfaceFloatingAction = {
  label: 'Действие вложенной страницы',
  onClick: vi.fn(),
  icon: 'plus' as const,
};

function CalendarCapsuleProbe() {
  const calendar = useNavigationCalendar();
  return <button onClick={() => calendar?.toggle()} aria-label="Календарь в фильтрах">
    {calendar?.opened ? 'Открыт' : 'Закрыт'}
  </button>;
}

function SurfaceFloatingActionRegistration() {
  useNavigationSurfaceFloatingAction(surfaceFloatingAction);
  return null;
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'touch';
    }
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function(this: HTMLElement) {
    return this.classList.contains('tab-link') ? 78 : 390;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(64);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    const width = this.classList.contains('tab-link') ? 78 : 390;
    const left = Number(this.dataset.index ?? 0) * 78;
    return { x: left, y: 0, left, top: 0, right: left + width, bottom: 64, width, height: 64, toJSON: () => ({}) };
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  window.history.replaceState({}, '');
});

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('NavigationShell MezfitNavbar integration', () => {
  it.each(['coach', 'client'] as const)('keeps Programs reachable from the %s Navbar menu after replacing its lower tab', role => {
    const onDestinationChange = vi.fn();
    const view = render(<NavigationShell me={{ ...me, roles: [role] }} activeRole={role}
      destination="discussions" context={null} onDestinationChange={onDestinationChange} onRoleSwitch={vi.fn()}>
      <div>Inbox</div>
    </NavigationShell>);
    const root = getPrimaryTabsRoot(view.container);
    expect(root.querySelector('[role="tab"][aria-label="Программы"]')).toBeNull();
    expect(root.querySelector('[role="tab"][aria-label="Обсуждения"]')?.getAttribute('aria-selected')).toBe('true');
    const menu = view.getByRole('button', { name: 'Меню страницы' });
    fireEvent.pointerDown(menu, { pointerType: 'touch', button: 0 });
    fireEvent.click(menu);
    fireEvent.click(view.getByRole('menuitem', { name: 'Программы' }));
    expect(onDestinationChange).toHaveBeenCalledWith('programs');
  });

  it('derives level-one identity from destination and delegates destination changes to bottom tabs', () => {
    const onDestinationChange = vi.fn();
    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="today"
        context={null}
        onDestinationChange={onDestinationChange}
        onRoleSwitch={vi.fn()}
      >
        <div>Today content</div>
      </NavigationShell>,
    );

    const identity = view.container.querySelector('.ui-mezfit-navbar__identity .ui-identity-action');
    expect(identity?.getAttribute('aria-label')).toBe('Сегодня');
    const tabsRoot = getPrimaryTabsRoot(view.container);
    const todayTab = tabsRoot.querySelector<HTMLButtonElement>('[role="tab"][aria-label="Сегодня"]');
    const programsTab = tabsRoot.querySelector<HTMLButtonElement>('[role="tab"][aria-label="Обсуждения"]');
    expect(todayTab?.getAttribute('aria-selected')).toBe('true');
    expect(tabsRoot.querySelectorAll('[role="tab"]')).toHaveLength(5);
    expect(tabsRoot.querySelector('[role="tab"][aria-label="Тренировка"]')).not.toBeNull();
    expect(tabsRoot.querySelector('[role="tab"][aria-label="Аналитика"]')).not.toBeNull();
    expect(tabsRoot.querySelector('[role="tab"][aria-label="Мой профиль"]')).not.toBeNull();
    expectTabIcon(tabsRoot, 'Сегодня', 'calendar-event');
    expectTabIcon(tabsRoot, 'Тренировка', 'barbell');
    expectTabIcon(tabsRoot, 'Обсуждения', 'message-circle');
    expectTabIcon(tabsRoot, 'Аналитика', 'chart-dots-2');
    expect(tabsRoot.querySelector('[aria-label="Мой профиль"] [role="img"]')).not.toBeNull();
    if (!programsTab) throw new Error('Missing Discussions liquid glass tab');

    fireEvent.click(programsTab);
    expect(onDestinationChange).toHaveBeenCalledWith('discussions');
  });

  it('shows the selected coach avatar beside the client Trainer action without changing its label', () => {
    const selectedCoach = {
      relationshipId: 'rlm700',
      userId: 'tg:700',
      telegramUserId: '700',
      displayName: 'Анна Белова',
    };
    const view = render(<NavigationShell me={me} activeRole="client" selectedCoach={selectedCoach}
      destination="today" context={null} onDestinationChange={vi.fn()} onRoleSwitch={vi.fn()}>
      <div>Today content</div>
    </NavigationShell>);
    const openMenu = () => {
      const trigger = view.getByRole('button', { name: 'Меню страницы' });
      fireEvent.pointerDown(trigger, { pointerType: 'touch', button: 0 });
      fireEvent.click(trigger);
    };
    openMenu();
    const trainer = view.getByRole('menuitem', { name: 'Тренер' });
    expect(trainer.textContent).toBe('Тренер');
    expect(trainer.parentElement?.querySelector('.ui-liquid-popover__avatar .ui-avatar--small.ui-avatar--fallback')?.textContent)
      .toBe('АБ');
    expect(trainer.querySelector('.ui-menu-item__leading .ui-icon')).toBeNull();
    expect(trainer.hasAttribute('disabled')).toBe(false);
  });

  it('shows the ordinary user icon when the client has not selected a coach', () => {
    const view = render(<NavigationShell me={me} activeRole="client" selectedCoach={null}
      destination="today" context={null} onDestinationChange={vi.fn()} onRoleSwitch={vi.fn()}>
      <div>Today content</div>
    </NavigationShell>);
    const trigger = view.getByRole('button', { name: 'Меню страницы' });
    fireEvent.pointerDown(trigger, { pointerType: 'touch', button: 0 });
    fireEvent.click(trigger);
    const trainer = view.getByRole('menuitem', { name: 'Тренер' });
    expect(trainer.parentElement?.querySelector('.ui-liquid-popover__avatar')).toBeNull();
    const icon = trainer.querySelector<HTMLElement>('.ui-menu-item__leading .ui-icon');
    expect(icon?.style.maskImage).toContain(getUiIconAsset('user', 'outline'));
  });

  it('forwards the shared glass preset and inherits global blur in navbar and primary tabs', () => {
    const view = render(
      <GlassSurfaceProvider blur={7}>
        <NavigationShell
          me={me}
          activeRole="client"
          destination="today"
          context={null}
          onDestinationChange={vi.fn()}
          onRoleSwitch={vi.fn()}
          glassPreset="clear"
        >
          <div>Today content</div>
        </NavigationShell>
      </GlassSurfaceProvider>,
    );

    const navbarSurfaces = [
      ...view.container.querySelectorAll<HTMLElement>('.ui-mezfit-navbar .ui-glass-surface'),
    ];
    expect(navbarSurfaces).toHaveLength(3);
    for (const surface of navbarSurfaces) {
      expect(surface.style.getPropertyValue('--ui-glass-surface-blur')).toBe('7px');
    }

    const primaryTabsSurface = getPrimaryTabsRoot(view.container).getElementById('toolbar-pane');
    expect(primaryTabsSurface?.classList.contains('ui-glass-surface')).toBe(true);
    expect(primaryTabsSurface?.style.getPropertyValue('--ui-glass-surface-blur')).toBe('7px');
  });

  it('uses the selected system glass material for the navbar menu popover', () => {
    const view = render(
      <GlassSurfaceProvider blur={7}>
        <NavigationShell
          me={me}
          activeRole="client"
          destination="today"
          context={null}
          onDestinationChange={vi.fn()}
          onRoleSwitch={vi.fn()}
          glassPreset="smoked"
          glassOptics
        >
          <div>Today content</div>
        </NavigationShell>
      </GlassSurfaceProvider>,
    );

    const menuButton = view.getByRole('button', { name: 'Меню страницы' });
    fireEvent.pointerDown(menuButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(menuButton);

    const navbarGlass = view.container.querySelector<HTMLElement>('.ui-mezfit-navbar .ui-glass-surface');
    const menuGlass = document.querySelector<HTMLElement>('[role="menu"][aria-label="Меню страницы"] .ui-liquid-popover__glass');
    expect(navbarGlass).not.toBeNull();
    expect(menuGlass).not.toBeNull();
    expect(menuGlass?.style.getPropertyValue('--ui-glass-surface-blur')).toBe('7px');
    expect(menuGlass?.style.getPropertyValue('--ui-glass-surface-tint-a'))
      .toBe(navbarGlass?.style.getPropertyValue('--ui-glass-surface-tint-a'));
    expect(menuGlass?.style.getPropertyValue('--ui-glass-surface-saturation'))
      .toBe(navbarGlass?.style.getPropertyValue('--ui-glass-surface-saturation'));
  });

  it.each(['coach', 'client'] as const)('uses the explicit current material for the %s Navbar menu even without inherited blur', role => {
    const view = render(<NavigationShell me={{ ...me, roles: [role] }} activeRole={role}
      destination="discussions" context={null} onDestinationChange={vi.fn()} onRoleSwitch={vi.fn()}
      glassPreset="blue" glassOptics={false} glassBlur={11}>
      <div>Inbox</div>
    </NavigationShell>);
    const menuButton = view.getByRole('button', { name: 'Меню страницы' });
    fireEvent.pointerDown(menuButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(menuButton);
    const menuGlass = view.getByRole('menu', { name: 'Меню страницы' })
      .querySelector<HTMLElement>('.ui-liquid-popover__glass');
    expect(menuGlass?.style.getPropertyValue('--ui-glass-surface-blur')).toBe('11px');
    expect(menuGlass?.style.getPropertyValue('--ui-glass-surface-tint-r')).toBe('10');
    expect(menuGlass?.style.getPropertyValue('--ui-glass-surface-tint-g')).toBe('74');
    expect(menuGlass?.style.getPropertyValue('--ui-glass-surface-tint-b')).toBe('138');
  });

  it('applies shell material settings to the tab-slot FAB', () => {
    const onClick = vi.fn();
    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="today"
        context={null}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
        glassPreset="frosted"
        glassOptics={false}
        floatingAction={{ label: 'Действие навигации', onClick, content: '+' }}
      >
        <div>Today content</div>
      </NavigationShell>,
    );

    const button = view.getByRole('button', { name: 'Действие навигации' });
    expect(button.classList.contains('ui-glass-surface')).toBe(true);
    expect(button.style.getPropertyValue('--ui-glass-surface-blur')).toBe('14px');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('uses Training as the fifth coach tab and keeps Settings in the system menu before About', () => {
    const coachMe = { ...me, roles: ['coach' as const] };
    const view = render(
      <NavigationShell
        me={coachMe}
        activeRole="coach"
        destination="clients"
        context={null}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
      >
        <div>Clients content</div>
      </NavigationShell>,
    );

    const tabsRoot = getPrimaryTabsRoot(view.container);
    expect(tabsRoot.querySelectorAll('[role="tab"]')).toHaveLength(5);
    expectTabIcon(tabsRoot, 'Сегодня', 'calendar-event');
    expectTabIcon(tabsRoot, 'Клиенты', 'users');
    expectTabIcon(tabsRoot, 'Обсуждения', 'message-circle');
    expectTabIcon(tabsRoot, 'Аналитика', 'chart-dots-2');
    expectTabIcon(tabsRoot, 'Тренировка', 'barbell');
    expect(tabsRoot.querySelector('[role="tab"][aria-label="Настройки"]')).toBeNull();

    const menuButton = view.getByRole('button', { name: 'Меню страницы' });
    fireEvent.pointerDown(menuButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(menuButton);
    const menuLabels = view.getAllByRole('menuitem').map((item) => item.textContent);
    expect(menuLabels).toEqual(['Мой профиль', 'Программы', 'Упражнения', 'Настройки', 'О приложении']);
    const profile = view.getByRole('menuitem', { name: 'Мой профиль' });
    expect(profile.textContent).toBe('Мой профиль');
    expect(profile.parentElement?.querySelector('.ui-liquid-popover__avatar .ui-avatar--small.ui-avatar--fallback')?.textContent).toBe('T');
    for (const [label, icon] of [
      ['Программы', 'clipboard-list'],
      ['Упражнения', 'barbell'],
      ['Настройки', 'settings'],
      ['О приложении', 'info-circle'],
    ] as const) {
      const artwork = view.getByRole('menuitem', { name: label })
        .querySelector<HTMLElement>('.ui-menu-item__leading .ui-icon');
      expect(artwork?.style.maskImage).toContain(getUiIconAsset(icon, 'outline'));
    }
    expect(view.queryByRole('menuitem', { name: 'Календарь' })).toBeNull();
  });

  it('renders the current account photo in the coach profile menu row', () => {
    const photoMe = { ...me, user: { ...me.user, photoUrl: '/my-photo.jpg' }, roles: ['coach' as const] };
    const view = render(<NavigationShell me={photoMe} activeRole="coach"
      destination="clients" context={null} onDestinationChange={vi.fn()} onRoleSwitch={vi.fn()}>
      <div>Clients content</div>
    </NavigationShell>);
    const menuButton = view.getByRole('button', { name: 'Меню страницы' });
    fireEvent.pointerDown(menuButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(menuButton);
    const profile = view.getByRole('menuitem', { name: 'Мой профиль' });
    expect(profile.textContent).toBe('Мой профиль');
    const photo = profile.parentElement?.querySelector<HTMLImageElement>('.ui-liquid-popover__avatar img.ui-avatar--small');
    expect(photo?.getAttribute('src')).toBe('/my-photo.jpg');
    expect(view.queryByRole('menuitem', { name: 'Календарь' })).toBeNull();
  });

  it('keeps level-one tabs interactive while rendering the surface action in the shared FAB slot', () => {
    const onDestinationChange = vi.fn();
    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="training"
        context={null}
        onDestinationChange={onDestinationChange}
        onRoleSwitch={vi.fn()}
        floatingAction={{
          label: 'Начать тренировку',
          onClick: vi.fn(),
          isShown: false,
          icon: 'barbell',
        }}
      >
        <SurfaceFloatingActionRegistration />
      </NavigationShell>,
    );

    const frame = view.container.querySelector<HTMLElement>('.navigation-primary-tabs');
    const button = view.getByRole('button', { name: 'Действие вложенной страницы' });
    expect(frame?.style.pointerEvents).toBe('');
    expect(button.closest('[data-liquid-glass-fab-slot]')).not.toBeNull();
    expect(button.closest('.navigation-primary-tabs')).toBe(frame);
    expect(view.queryByRole('button', { name: 'Начать тренировку' })).toBeNull();

    const tabsRoot = getPrimaryTabsRoot(view.container);
    const todayTab = tabsRoot.querySelector<HTMLButtonElement>('[role="tab"][aria-label="Сегодня"]');
    if (!todayTab) throw new Error('Missing Today tab');
    fireEvent.click(todayTab);
    expect(onDestinationChange).toHaveBeenCalledWith('today');
  });

  it('renders a page-owned primary action through the tab-bar FAB slot', () => {
    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="programs"
        context={null}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
        floatingAction={{
          label: 'Открыть тренировку',
          onClick: vi.fn(),
          content: <span>W</span>,
        }}
      >
        <ProgramFloatingActionRegistration />
      </NavigationShell>,
    );

    expect(view.getByRole('button', { name: 'Создать программу' })).not.toBeNull();
    expect(view.queryByRole('button', { name: 'Открыть тренировку' })).toBeNull();
    expect(view.container.querySelector('[data-liquid-glass-fab-slot]')).not.toBeNull();
  });

  it('keeps My profile as the fifth selected primary tab with no FAB', () => {
    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="profile"
        context={null}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
        floatingAction={{
          label: 'Открыть тренировку',
          onClick: vi.fn(),
          content: <span>W</span>,
        }}
      >
        <div>Profile content</div>
      </NavigationShell>,
    );

    const tabsRoot = getPrimaryTabsRoot(view.container);
    const profileTab = tabsRoot.querySelector('[role="tab"][aria-label="Мой профиль"]');
    expect(tabsRoot.querySelectorAll('[role="tab"]')).toHaveLength(5);
    expect(profileTab?.getAttribute('aria-selected')).toBe('true');
    expect(view.container.querySelector('[data-liquid-glass-fab-slot]')).toBeNull();
  });

  it('allows level-one pages to provide contextual identity and menu actions without creating Back history', () => {
    const pageAction = vi.fn();
    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="today"
        context={{
          level: 1,
          title: 'Сегодня',
          identity: { title: 'Мой день', icon: 'home' },
          menuActions: [{ id: 'refresh', label: 'Обновить день', onSelect: pageAction }],
        }}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
      >
        <div>Today content</div>
      </NavigationShell>,
    );

    const identity = view.container.querySelector('.ui-mezfit-navbar__identity .ui-identity-action');
    expect(identity?.getAttribute('aria-label')).toBe('Мой день');
    expect(getPrimaryTabsRoot(view.container).querySelector('[role="tab"][aria-label="Сегодня"]')).not.toBeNull();
    expect(view.container.querySelector('.ui-mezfit-navbar__side--left')?.getAttribute('aria-hidden')).toBe('true');

    const menuButton = view.getByRole('button', { name: 'Меню страницы' });
    fireEvent.pointerDown(menuButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(menuButton);
    expect(view.getByRole('menu', { name: 'Меню страницы' })).not.toBeNull();
    fireEvent.click(view.getByRole('menuitem', { name: 'Обновить день' }));

    expect(pageAction).toHaveBeenCalledTimes(1);
  });

  it('lets a level-one schedule own viewport layout and toggles the calendar from the navbar', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => (
      window.setTimeout(() => callback(0), 0)
    ));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));

    const onCalendarDateChange = vi.fn();
    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="today"
        context={{
          level: 1,
          title: 'Пн, 5 октября',
          identity: { title: 'Пн, 5 октября', icon: 'calendar-event' },
          calendar: {
            value: '2026-10-05',
            onChange: onCalendarDateChange,
            dayStatuses: [{ date: '2026-10-06', status: 'scheduled' }],
          },
          contentMode: 'viewport',
        }}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
      >
        <div>Schedule content</div>
      </NavigationShell>,
    );

    expect(view.container.querySelector('.navigation-content')?.classList.contains('navigation-content--viewport')).toBe(true);
    const identity = view.container.querySelector('.ui-mezfit-navbar__identity .ui-identity-action');
    expect(identity?.getAttribute('aria-label')).toBe('Пн, 5 октября');

    const calendarButton = view.getByRole('button', { name: 'Открыть календарь' });
    const identityAction = view.container.querySelector<HTMLElement>('.ui-identity-action--double');
    if (!identityAction) throw new Error('Missing double identity action');

    fireEvent.pointerDown(calendarButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(calendarButton);
    fireEvent.animationEnd(identityAction);

    const panel = view.container.querySelector<HTMLElement>('[data-date-picker-surface="top-panel"]');
    await waitFor(() => {
      expect(panel?.getAttribute('data-state')).toBe('opened');
      expect(view.getByRole('button', { name: 'Закрыть календарь' }).getAttribute('aria-expanded')).toBe('true');
      expect(view.container.querySelector('[data-day-status="scheduled"]')).not.toBeNull();
    });

    const closeCalendarButton = view.getByRole('button', { name: 'Закрыть календарь' });
    fireEvent.pointerDown(closeCalendarButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(closeCalendarButton);
    fireEvent.animationEnd(identityAction);

    await waitFor(() => {
      expect(panel?.getAttribute('data-state')).toBe('closed');
      expect(view.getByRole('button', { name: 'Открыть календарь' }).getAttribute('aria-expanded')).toBe('false');
    });
  });

  it('opens the navbar-owned top calendar from a profile filter capsule', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => (
      window.setTimeout(() => callback(0), 0)
    ));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));

    const view = render(<NavigationShell me={me} activeRole="client" destination="profile"
      context={{ level: 1, title: 'Мой профиль' }} onDestinationChange={vi.fn()} onRoleSwitch={vi.fn()}>
      <CalendarCapsuleProbe />
    </NavigationShell>);
    const capsule = view.getByRole('button', { name: 'Календарь в фильтрах' });
    expect(capsule.textContent).toBe('Закрыт');
    fireEvent.click(capsule);
    const panel = view.container.querySelector<HTMLElement>('[data-date-picker-surface="top-panel"]');
    await waitFor(() => {
      expect(capsule.textContent).toBe('Открыт');
      expect(panel?.getAttribute('data-state')).toBe('opened');
    });
    const closeCalendarButton = view.getByRole('button', { name: 'Закрыть календарь' });
    fireEvent.pointerDown(closeCalendarButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(closeCalendarButton);
    const identityAction = view.container.querySelector<HTMLElement>('.ui-identity-action--double');
    if (!identityAction) throw new Error('Missing double identity action');
    fireEvent.animationEnd(identityAction);
    await waitFor(() => {
      expect(capsule.textContent).toBe('Закрыт');
      expect(panel?.getAttribute('data-state')).toBe('closed');
    });
  });

  it('closes the calendar when primary navigation changes', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => (
      window.setTimeout(() => callback(0), 0)
    ));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));

    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="today"
        context={null}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
      >
        <div>Today content</div>
      </NavigationShell>,
    );

    const calendarButton = view.getByRole('button', { name: 'Открыть календарь' });
    const identityAction = view.container.querySelector<HTMLElement>('.ui-identity-action--double');
    if (!identityAction) throw new Error('Missing double identity action');
    fireEvent.pointerDown(calendarButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(calendarButton);
    fireEvent.animationEnd(identityAction);

    const panel = view.container.querySelector<HTMLElement>('[data-date-picker-surface="top-panel"]');
    await waitFor(() => {
      expect(panel?.getAttribute('data-state')).toBe('opened');
    });

    const programsTab = getPrimaryTabsRoot(view.container)
      .querySelector<HTMLButtonElement>('[role="tab"][aria-label="Обсуждения"]');
    if (!programsTab) throw new Error('Missing Discussions liquid glass tab');
    fireEvent.click(programsTab);

    expect(panel?.getAttribute('data-state')).toBe('closed');
  });

  it('closes the calendar before nested Back navigation', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => (
      window.setTimeout(() => callback(0), 0)
    ));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));

    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="today"
        context={{
          title: 'Детали',
          identity: { title: 'Детали', icon: 'calendar-event' },
          calendar: { value: '2026-10-05', onChange: vi.fn() },
          onBack: vi.fn(),
        }}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
      >
        <div>Nested content</div>
      </NavigationShell>,
    );

    const calendarButton = view.getByRole('button', { name: 'Открыть календарь' });
    const identityAction = view.container.querySelector<HTMLElement>('.ui-identity-action--double');
    if (!identityAction) throw new Error('Missing double identity action');
    fireEvent.pointerDown(calendarButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(calendarButton);
    fireEvent.animationEnd(identityAction);

    const panel = view.container.querySelector<HTMLElement>('[data-date-picker-surface="top-panel"]');
    await waitFor(() => {
      expect(panel?.getAttribute('data-state')).toBe('opened');
    });

    const navbarBack = view.getByRole('button', { name: 'Назад' });
    fireEvent.click(navbarBack);
    fireEvent.animationEnd(navbarBack);
    await waitFor(() => {
      expect(panel?.getAttribute('data-state')).toBe('closed');
    });
  });

  it('opens the page menu immediately without waiting for the shared double-action animation', () => {
    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="today"
        context={null}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
      >
        <div>Today content</div>
      </NavigationShell>,
    );

    const menuButton = view.getByRole('button', { name: 'Меню страницы' });
    fireEvent.pointerDown(menuButton, { pointerType: 'touch', button: 0 });
    fireEvent.click(menuButton);

    const doubleAction = view.container.querySelector('.ui-identity-action--double');
    expect(doubleAction).not.toBeNull();
    expect(doubleAction?.classList.contains('ui-identity-action--animating')).toBe(true);
    expect(view.getByRole('menu', { name: 'Меню страницы' })).not.toBeNull();
  });

  it('uses configured glass for the program FAB popover, with two icon actions and hidden source', async () => {
    const phaseAction = vi.fn();
    const action = {
      label: 'Добавить',
      icon: 'plus' as const,
      popoverItems: [
        { id: 'day', icon: 'plus' as const, label: 'День' },
        { id: 'phase', icon: 'plus' as const, label: 'Фаза', onSelect: phaseAction },
      ],
    };
    function ProgramActionRegistration() {
      useNavigationSurfaceFloatingAction(action);
      return null;
    }
    const view = render(
      <NavigationShell
        me={{ ...me, roles: ['coach' as const] }}
        activeRole="coach"
        destination="programs"
        context={{ level: 2, title: 'Детали программы' }}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
        glassPreset="smoked"
        glassOptics={false}
      >
        <ProgramActionRegistration />
      </NavigationShell>,
    );

    const button = view.getByRole('button', { name: 'Добавить' });
    fireEvent.click(button);
    const menu = view.getByRole('menu', { name: 'Добавить' });
    expect(menu.querySelectorAll('.ui-menu-item__leading .ui-icon')).toHaveLength(2);
    expect(view.getByRole('menuitem', { name: 'День' })).not.toBeNull();
    expect(view.getByRole('menuitem', { name: 'Фаза' })).not.toBeNull();
    expect(button.style.visibility).toBe('hidden');
    const glass = menu.querySelector<HTMLElement>('.ui-liquid-popover__glass');
    expect(glass?.style.getPropertyValue('--ui-glass-surface-blur')).toBe('8px');

    fireEvent.click(view.getByRole('menuitem', { name: 'День' }));
    expect(phaseAction).not.toHaveBeenCalled();
    await waitFor(() => expect(button.style.visibility).not.toBe('hidden'));

    fireEvent.click(button);
    fireEvent.click(view.getByRole('menuitem', { name: 'Фаза' }));
    expect(phaseAction).toHaveBeenCalledOnce();
    await waitFor(() => expect(button.style.visibility).not.toBe('hidden'));
  });

  it('renders a level-two surface FAB outside the page scroller and keeps root fallback hidden', () => {
    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="today"
        context={{ title: 'Тренировка', scrollKey: 'workout:root', onBack: vi.fn() }}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
        floatingAction={{ label: 'Открыть тренировку', onClick: vi.fn(), icon: 'barbell' }}
        glassPreset="frosted"
        glassOptics={false}
      >
        <SurfaceFloatingActionRegistration />
      </NavigationShell>,
    );

    const button = view.getByRole('button', { name: 'Действие вложенной страницы' });
    const scroll = view.container.querySelector('.navigation-content');
    const frame = button.closest<HTMLElement>('.navigation-primary-tabs');
    const standalone = button.closest<HTMLElement>('[data-liquid-glass-floating-action-slot]');
    const fabSlot = button.closest<HTMLElement>('[data-liquid-glass-fab-slot]');
    expect(frame?.style.pointerEvents).toBe('none');
    expect(standalone?.style.pointerEvents).toBe('none');
    expect(fabSlot?.style.pointerEvents).toBe('auto');
    expect(button.closest('.navigation-primary-tabs')).toBe(frame);
    expect(button.classList.contains('ui-glass-surface')).toBe(true);
    expect(button.style.getPropertyValue('--ui-glass-surface-blur')).toBe('14px');
    expect(scroll?.contains(button)).toBe(false);
    expect(view.queryByRole('button', { name: 'Открыть тренировку' })).toBeNull();
    expect(view.container.querySelector('.navigation-primary-tabs > div')?.hasAttribute('hidden')).toBe(true);
  });

  it('uses a contextual avatar identity and hides first-level tabs on level two', () => {
    const view = render(
      <NavigationShell
        me={me}
        activeRole="client"
        destination="today"
        context={{
          title: 'Анна Смирнова',
          identity: {
            title: 'Анна Смирнова',
            avatar: { name: 'Анна Смирнова' },
          },
          onBack: vi.fn(),
        }}
        onDestinationChange={vi.fn()}
        onRoleSwitch={vi.fn()}
      >
        <div>Client content</div>
      </NavigationShell>,
    );

    expect(view.container.querySelector('.ui-mezfit-navbar__identity .ui-avatar')).not.toBeNull();
    expect(view.container.querySelector<HTMLElement>('.navigation-primary-tabs')?.style.pointerEvents).toBe('none');
    expect(view.container.querySelector('.navigation-primary-tabs > div')?.hasAttribute('hidden')).toBe(true);
    expect(view.container.querySelector('[data-liquid-glass-floating-action-slot]')).toBeNull();
    expect(view.getByRole('button', { name: 'Назад' })).not.toBeNull();
  });
  it('navigates a client to My profile from a contextual header avatar', () => {
    const onDestinationChange = vi.fn();
    const view = render(<NavigationShell me={me} activeRole="client" destination="today"
      context={{ title: 'Мой аватар', identity: {
        title: 'Мой аватар', avatar: { name: 'Мой аватар' },
      }, onBack: vi.fn() }}
      onDestinationChange={onDestinationChange} onRoleSwitch={vi.fn()}>
      <div>Тренировка</div>
    </NavigationShell>);
    const action = view.getByRole('button', { name: 'Мой аватар' });
    fireEvent.click(action);
    fireEvent.animationEnd(action);
    expect(onDestinationChange).toHaveBeenCalledWith('profile');
  });

  it('delegates a coach client-avatar activation to its owning profile context', () => {
    const onIdentityClick = vi.fn();
    const onDestinationChange = vi.fn();
    const view = render(<NavigationShell me={{ ...me, roles: ['coach' as const] }} activeRole="coach"
      destination="clients" context={{ title: 'Клиент', identity: {
        title: 'Клиент', avatar: { name: 'Клиент' },
      }, onBack: vi.fn(), onIdentityClick }}
      onDestinationChange={onDestinationChange} onRoleSwitch={vi.fn()}>
      <div>Профиль клиента</div>
    </NavigationShell>);
    const action = view.getByRole('button', { name: 'Клиент' });
    fireEvent.click(action);
    fireEvent.animationEnd(action);
    expect(onIdentityClick).toHaveBeenCalledOnce();
    expect(onDestinationChange).not.toHaveBeenCalled();
  });

});
