// App shell layout in Chromium (UI-NAV App Shell; UI-DS Brand), driven
// through the development-only shell preview #/dev/shell.
import { expect, test } from '@playwright/test';
import { SHELL_FIXTURE_USERS } from '../../src/shell/dev/fixtures.js';
import {
  collapseButton,
  drawerButton,
  expandButton,
  hexToRgb,
  openShell,
  revealNavLink,
  shellUrl,
  sidebarNav,
  sidebarWidth,
} from './helpers/shell.js';

test.describe('top bar', () => {
  // @spec UI-NAV-SHELL-001
  test('is a sticky top bar 64 px high that stays at the top while the page scrolls', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await openShell(page, { role: 'administrator', path: '#/work' });
    const banner = page.getByRole('banner');
    await expect(banner).toBeVisible();
    const box = await banner.boundingBox();
    expect(Math.round(box.height)).toBe(64);

    const sticky = await banner.evaluate((el) => {
      for (let node = el; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.position === 'sticky') return { position: style.position, top: style.top };
      }
      return null;
    });
    expect(sticky).toEqual({ position: 'sticky', top: '0px' });

    // Make the page taller than the viewport, scroll, and check the bar is still at the top.
    await page.evaluate(() => {
      const spacer = document.createElement('div');
      spacer.style.height = '3000px';
      document.getElementById('main-content').appendChild(spacer);
    });
    await page.mouse.move(800, 400);
    await page.mouse.wheel(0, 1200);
    await page.waitForTimeout(200);
    const after = await banner.boundingBox();
    expect(Math.round(after.y)).toBe(0);
    expect(Math.round(after.height)).toBe(64);
  });

  for (const width of [1024, 1440]) {
    // @spec UI-NAV-SHELL-002
    test(`shows the breadcrumb trail at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await openShell(page, { role: 'qa_lead', path: '#/evaluations/EV-1034' });
      const crumb = page.getByRole('banner').getByRole('navigation', { name: /breadcrumb/i });
      await expect(crumb).toBeVisible();
      await expect(crumb).toContainText('Evaluations');
      await expect(crumb).toContainText('EV-1034');
    });
  }

  // @spec UI-NAV-MENU-024
  test('shows no breadcrumb trail on a top-level page', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openShell(page, { role: 'qa_lead', path: '#/pipeline' });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pipeline');
    await expect(page.getByRole('banner').getByRole('navigation', { name: /breadcrumb/i })).toHaveCount(0);
    await expect(page.getByRole('banner')).not.toContainText('Pipeline');
  });

  // @spec UI-DS-STYLE-003
  test('renders the record ID of the current crumb and the h1 in the monospace stack', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openShell(page, { role: 'qa_lead', path: '#/evaluations/EV-1034' });
    const families = await page.evaluate(() => {
      const familyOf = (root) => {
        const el = [...root.querySelectorAll('*')].find((node) => node.textContent === 'EV-1034' && node.children.length === 0);
        return el ? getComputedStyle(el).fontFamily : null;
      };
      return {
        crumb: familyOf(document.querySelector('header [aria-current="page"]')),
        h1: familyOf(document.querySelector('main h1')),
      };
    });
    for (const family of [families.crumb, families.h1]) {
      expect(family).toMatch(/^ui-monospace,\s*"Cascadia Mono",\s*Consolas,\s*monospace$/);
    }
  });

  for (const width of [375, 800, 1023]) {
    // @spec UI-NAV-SHELL-028
    test(`shows the 32 px brand tile beside the menu button at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await openShell(page, { role: 'qas', path: '#/work' });
      const banner = page.getByRole('banner');
      const menuButton = drawerButton(page);
      await expect(menuButton).toBeVisible();
      const mark = banner.getByRole('img', { name: 'Datumline' });
      await expect(mark).toBeVisible();
      const tile = banner.locator('[data-slot="topbar-brand"]');
      const [buttonBox, tileBox] = [await menuButton.boundingBox(), await tile.boundingBox()];
      expect(Math.round(tileBox.width)).toBe(32);
      expect(Math.round(tileBox.height)).toBe(32);
      // Beside the button: to its right, with only the bar's gap between them.
      expect(tileBox.x).toBeGreaterThanOrEqual(buttonBox.x + buttonBox.width);
      expect(tileBox.x - (buttonBox.x + buttonBox.width)).toBeLessThanOrEqual(12);
      // The top bar still fits the viewport.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }

  for (const [role, width] of [['qas', 360], ['qas', 390], ['qa_lead', 360], ['administrator', 390]]) {
    // @spec UI-NAV-SHELL-029
    test(`shows the full environment name in the strip beneath the top bar for ${role} at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await openShell(page, { role, path: '#/work' });
      const banner = page.getByRole('banner');
      await expect(banner.locator('[title="Local pilot · synthetic data only"]')).toBeHidden();
      const strip = page.locator('[title="Local pilot · synthetic data only"]').filter({ visible: true });
      await expect(strip).toHaveCount(1);
      const bannerBox = await banner.boundingBox();
      const shown = await strip.evaluate((el) => {
        const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
        const box = el.getBoundingClientRect();
        return {
          text: el.textContent,
          clipped: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1,
          lines: Math.round((box.height - ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce((sum, key) => sum + parseFloat(getComputedStyle(el)[key]), 0)) / lineHeight),
          iconShown: el.querySelector('svg') !== null,
          top: box.top,
          width: box.width,
        };
      });
      expect(shown.text).toBe('Local pilot · synthetic data only');
      expect(shown.clipped).toBe(false);
      expect(shown.lines).toBe(1);
      expect(shown.iconShown).toBe(false);
      expect(Math.round(shown.top)).toBe(Math.round(bannerBox.y + bannerBox.height));
      expect(Math.round(shown.width)).toBe(width);
      // The user menu trigger is the avatar alone, still named for the user.
      const trigger = banner.getByRole('button', { name: new RegExp(`^${SHELL_FIXTURE_USERS[role].name}`) });
      await expect(trigger).toBeVisible();
      const triggerIcons = await trigger.evaluate(
        (el) => [...el.querySelectorAll('svg')].filter((svg) => getComputedStyle(svg).display !== 'none').length,
      );
      expect(triggerIcons).toBe(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }

  // @spec UI-NAV-SHELL-029
  test('shows the environment tag with its icon in the top bar, no strip, and the user menu chevron at 640 px', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 800 });
    await openShell(page, { role: 'qas', path: '#/work' });
    const banner = page.getByRole('banner');
    await expect(banner.locator('[title="Local pilot · synthetic data only"] svg')).toBeVisible();
    await expect(page.locator('[title="Local pilot · synthetic data only"]').filter({ visible: true })).toHaveCount(1);
    await expect(banner.getByRole('button', { name: new RegExp(`^${SHELL_FIXTURE_USERS.qas.name}`) }).locator('svg')).toBeVisible();
  });

  // @spec UI-NAV-SHELL-028
  test('shows no brand tile in the top bar at 1024 px', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await openShell(page, { role: 'qas', path: '#/work' });
    await expect(page.getByRole('banner').locator('[data-slot="topbar-brand"]')).toHaveCount(0);
  });
});

/** How far the sidebar column is from the 64 px rail width (a 1 px divider is tolerated). */
async function railOffset(page) {
  return Math.abs((await sidebarWidth(page)) - 64);
}

test.describe('sidebar collapse', () => {
  // @spec UI-NAV-SHELL-011, UI-NAV-SHELL-012, UI-NAV-SHELL-023
  test('collapses to a 64 px rail, keeps the choice across reload, and expands again', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openShell(page, { role: 'qa_lead' });
    const expanded = await sidebarWidth(page);
    expect(expanded).toBeGreaterThan(64);

    await collapseButton(page).click();
    await expect(expandButton(page)).toBeVisible();
    await expect.poll(() => railOffset(page)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => localStorage.getItem('datumline:sidebar'))).toBe('collapsed');

    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(expandButton(page)).toBeVisible();
    await expect.poll(() => railOffset(page)).toBeLessThanOrEqual(1);

    await expandButton(page).click();
    await expect(collapseButton(page)).toBeVisible();
    await expect.poll(() => sidebarWidth(page)).toBe(expanded);
    expect(await page.evaluate(() => localStorage.getItem('datumline:sidebar'))).toBe('expanded');

    await page.reload();
    await expect(collapseButton(page)).toBeVisible();
    await expect.poll(() => sidebarWidth(page)).toBe(expanded);
  });

  // @spec UI-NAV-SHELL-013
  test('never collapses on its own when the route changes', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openShell(page, { role: 'administrator', path: '#/work' });
    const expanded = await sidebarWidth(page);
    for (const name of ['Pipeline', 'Evaluations', 'Overview', 'Reports', 'Users', 'Programs', 'System health']) {
      await (await revealNavLink(sidebarNav(page), name)).click();
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await sidebarWidth(page), name).toBe(expanded);
      await expect(collapseButton(page)).toBeVisible();
    }
    await page.goto(shellUrl({ role: 'administrator', path: '#/evaluations/EV-1034' }));
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await sidebarWidth(page)).toBe(expanded);
  });
});

test.describe('sidebar header', () => {
  // @spec UI-DS-BRAND-027
  test('shows the default endorsement line in full, on at most two lines', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openShell(page, { role: 'qa_lead' });
    const endorsement = page.getByText('CARE NETWORK · CALL QUALITY', { exact: true }).first();
    await expect(endorsement).toBeVisible();
    const box = await endorsement.evaluate((el) => ({
      cut: el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
      lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)),
    }));
    expect(box.cut, 'no part of the line is cut off').toBe(false);
    expect(box.lines).toBeLessThanOrEqual(2);
  });

  // @spec UI-DS-BRAND-015, UI-DS-BRAND-005
  test('shows the 24 px mono mark in a 32 px tile, "Datumline" at h3 weight and the endorsement line muted', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openShell(page, { role: 'qa_lead' });
    const name = page.getByText('Datumline', { exact: true }).first();
    const endorsement = page.getByText('CARE NETWORK · CALL QUALITY', { exact: true }).first();
    await expect(name).toBeVisible();
    await expect(endorsement).toBeVisible();

    // h3 weight is 600 (UI-DS type scale).
    expect(await name.evaluate((el) => getComputedStyle(el).fontWeight)).toBe('600');

    const muted = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim(),
    );
    expect(muted).toMatch(/^#[0-9a-f]{3,6}$/i);
    const caption = await endorsement.evaluate((el) => ({
      color: getComputedStyle(el).color,
      size: getComputedStyle(el).fontSize,
      tag: el.tagName,
    }));
    expect(caption.color).toBe(hexToRgb(muted));
    expect(caption.size).toBe('12px');
    expect(caption.tag).not.toBe('IMG');

    const mark = await name.evaluate((el) => {
      let scope = el.parentElement;
      while (scope && !scope.querySelector('svg, img')) scope = scope.parentElement;
      const graphic = scope?.querySelector('svg, img');
      if (!graphic) return null;
      const box = graphic.getBoundingClientRect();
      let tile = graphic.parentElement;
      while (tile && Math.round(tile.getBoundingClientRect().width) < 32) tile = tile.parentElement;
      const tileBox = tile.getBoundingClientRect();
      return {
        mark: [Math.round(box.width), Math.round(box.height)],
        tile: [Math.round(tileBox.width), Math.round(tileBox.height)],
        source: graphic.tagName === 'IMG' ? graphic.getAttribute('src') : null,
      };
    });
    expect(mark).not.toBeNull();
    expect(mark.mark).toEqual([24, 24]);
    expect(mark.tile).toEqual([32, 32]);
    if (mark.source) expect(mark.source).toContain('d1-mark-mono.svg');
  });

  // @spec UI-DS-BRAND-016
  test('shows only the 32 px mark tile while the sidebar is collapsed', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openShell(page, { role: 'qa_lead' });
    await collapseButton(page).click();
    await expect(expandButton(page)).toBeVisible();
    // Neither the product name nor the endorsement line is shown (visually hidden text is allowed).
    for (const text of ['Datumline', 'CARE NETWORK · CALL QUALITY']) {
      const shown = await page.getByText(text, { exact: true }).evaluateAll((els) =>
        els.filter((el) => {
          const box = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return box.width > 1 && box.height > 1 && style.visibility !== 'hidden' && style.opacity !== '0';
        }).length,
      );
      expect(shown, text).toBe(0);
    }

    const tiles = await sidebarNav(page).evaluate((nav) => {
      const column = nav.closest('aside') ?? nav.parentElement;
      return [...column.querySelectorAll('*')]
        .filter((el) => {
          const box = el.getBoundingClientRect();
          return Math.round(box.width) === 32 && Math.round(box.height) === 32 && el.querySelector('svg, img');
        })
        .map((el) => {
          const graphic = el.querySelector('svg, img').getBoundingClientRect();
          return [Math.round(graphic.width), Math.round(graphic.height)];
        });
    });
    expect(tiles).toContainEqual([24, 24]);
  });
});

test.describe('drawer below 1024 px', () => {
  // @spec UI-NAV-SHELL-030
  test('puts the endorsement line on one line under the product name, aligned with it, at 390 px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openShell(page, { role: 'qa_lead', path: '#/work' });
    await drawerButton(page).click();
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    const name = drawer.getByText('Datumline', { exact: true });
    const endorsement = drawer.getByText('CARE NETWORK · CALL QUALITY', { exact: true });
    await expect(name).toBeVisible();
    await expect(endorsement).toBeVisible();
    // Every box in one frame, so the drawer's slide-in moves them together.
    const { nameBox, lineBox, tileBox } = await drawer.evaluate((panel) => {
      const find = (text) =>
        [...panel.querySelectorAll('span')].find((el) => el.children.length === 0 && el.textContent === text).getBoundingClientRect().toJSON();
      const heading = panel.querySelector('h2');
      const tile = [...heading.querySelectorAll('*')].find((el) => {
        const box = el.getBoundingClientRect();
        return Math.round(box.width) === 32 && Math.round(box.height) === 32 && el.querySelector('svg, img');
      });
      return {
        nameBox: find('Datumline'),
        lineBox: find('CARE NETWORK · CALL QUALITY'),
        tileBox: tile ? tile.getBoundingClientRect().toJSON() : null,
      };
    });
    expect(Math.abs(lineBox.x - nameBox.x)).toBeLessThanOrEqual(1);
    expect(lineBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height - 1);
    const lineHeight = await endorsement.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    expect(Math.round(lineBox.height / lineHeight)).toBe(1);
    // The title carries the 32 px tile to the left of the product name.
    expect(tileBox).not.toBeNull();
    expect(tileBox.x + tileBox.width).toBeLessThanOrEqual(nameBox.x);
  });

  // @spec UI-NAV-SHELL-014, UI-NAV-SHELL-015, UI-NAV-SHELL-016
  test('opens from the menu button over a scrim, closes on Escape, and returns focus', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    await openShell(page, { role: 'program_director' });

    await expect(sidebarNav(page)).toBeHidden();
    const menuButton = drawerButton(page);
    await expect(menuButton).toBeVisible();

    await menuButton.click();
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('link', { name: 'My Work', exact: true })).toBeVisible();
    await expect(drawer.getByRole('link', { name: 'SLA governance', exact: true })).toBeVisible();

    // A scrim covers the page outside the drawer.
    const drawerBox = await drawer.boundingBox();
    const covered = await page.evaluate(
      ({ x, y }) => {
        const hit = document.elementFromPoint(x, y);
        const main = document.getElementById('main-content');
        return { hitsMain: !!(main && main.contains(hit)), hitsTopBar: !!hit?.closest('header') };
      },
      { x: Math.min(790, drawerBox.x + drawerBox.width + 40), y: 450 },
    );
    expect(covered).toEqual({ hitsMain: false, hitsTopBar: false });

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(menuButton).toBeFocused();
  });

  // @spec UI-NAV-SHELL-014
  test('shows the persistent sidebar and no menu button at 1024 px', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await openShell(page, { role: 'qa_lead' });
    await expect(sidebarNav(page)).toBeVisible();
    await expect(drawerButton(page)).toBeHidden();
  });
});

test.describe('routed page changes', () => {
  // @spec UI-NAV-SHELL-020
  test('changes the routed page with no transition animation', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openShell(page, { role: 'qa_lead', path: '#/work' });
    await page.evaluate(() => {
      const main = document.getElementById('main-content');
      window.__maxH1 = main.querySelectorAll('h1').length;
      new MutationObserver(() => {
        window.__maxH1 = Math.max(window.__maxH1, main.querySelectorAll('h1').length);
      }).observe(main, { childList: true, subtree: true });
    });
    await sidebarNav(page).getByRole('link', { name: 'Pipeline', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Pipeline' })).toBeVisible();
    expect(await page.evaluate(() => window.__maxH1)).toBe(1);

    // The main region and the routed page container carry no animation, fade or slide.
    const mainMotion = await page.evaluate(() => {
      const main = document.getElementById('main-content');
      const style = getComputedStyle(main);
      const routed = main.firstElementChild ? getComputedStyle(main.firstElementChild) : null;
      return {
        mainAnimation: style.animationName,
        pageAnimation: routed ? routed.animationName : 'none',
        pageOpacity: routed ? routed.opacity : '1',
        pageTransform: routed ? routed.transform : 'none',
      };
    });
    expect(mainMotion).toEqual({ mainAnimation: 'none', pageAnimation: 'none', pageOpacity: '1', pageTransform: 'none' });
  });
});

test.describe('print route', () => {
  // @spec UI-NAV-SHELL-024
  test('renders #/evaluations/:id/print without the top bar, sidebar or banner slot', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openShell(page, { role: 'qa_lead', path: '#/evaluations/EV-1034/print' });
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.getByRole('banner')).toHaveCount(0);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'My Work', exact: true })).toHaveCount(0);
    await expect(page.getByText('Local pilot · synthetic data only')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});

test.describe('sidebar on a long page', () => {
  // @spec UI-NAV-SHELL-036
  test('stays in view at the viewport height while the page scrolls, and scrolls its items inside itself', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 600 });
    await openShell(page, { role: 'administrator', path: '#/work' });
    await page.evaluate(() => {
      const spacer = document.createElement('div');
      spacer.style.height = '3000px';
      document.getElementById('main-content').appendChild(spacer);
    });
    await page.mouse.move(800, 400);
    await page.mouse.wheel(0, 1500);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);

    const aside = sidebarNav(page).locator('xpath=ancestor::aside[1]');
    const box = await aside.boundingBox();
    expect(Math.round(box.y), 'the sidebar top is still at the viewport top').toBe(0);
    expect(Math.round(box.height), 'the sidebar is the viewport height').toBe(600);
    await expect(sidebarNav(page).getByRole('link', { name: 'My Work', exact: true })).toBeInViewport();

    // The item list ends inside the viewport and scrolls inside the sidebar when it is taller.
    const nav = await sidebarNav(page).evaluate((el) => ({ overflowY: getComputedStyle(el).overflowY, bottom: el.getBoundingClientRect().bottom }));
    expect(nav.overflowY).toBe('auto');
    expect(nav.bottom).toBeLessThanOrEqual(600);
  });
});

test.describe('sidebar groups on a long navigation', () => {
  const GROUPS = ['Work', 'Records', 'Insights', 'Configuration'];
  const toggle = (page, name) => sidebarNav(page).getByRole('button', { name, exact: true });
  const navFits = (page) => sidebarNav(page).evaluate((nav) => nav.scrollHeight <= nav.clientHeight);

  // @spec UI-NAV-SHELL-041, UI-NAV-SHELL-042
  test('makes the Administrator groups disclosures at 1440x900, opens the current page group, and reaches SLA governance without scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openShell(page, { role: 'administrator', path: '#/work' });
    for (const name of GROUPS) await expect(toggle(page, name)).toHaveAttribute('aria-expanded', name === 'Work' ? 'true' : 'false');
    await expect(sidebarNav(page).getByRole('link', { name: 'My Work', exact: true })).toBeVisible();
    await expect(sidebarNav(page).getByRole('link', { name: 'SLA governance', exact: true })).toHaveCount(0);

    await toggle(page, 'Configuration').click();
    await expect(toggle(page, 'Configuration')).toHaveAttribute('aria-expanded', 'true');
    const governance = sidebarNav(page).getByRole('link', { name: 'SLA governance', exact: true });
    await expect(governance).toBeInViewport({ ratio: 1 });
    expect(await navFits(page), 'the open groups fit without scrolling the navigation').toBe(true);

    // The user's choice holds across a route change; a group with no choice follows the current page.
    await toggle(page, 'Records').click();
    await sidebarNav(page).getByRole('link', { name: 'Users', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Users');
    await expect(sidebarNav(page).getByRole('link', { name: 'Users', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(toggle(page, 'Configuration')).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle(page, 'Records')).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle(page, 'Work')).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle(page, 'Insights')).toHaveAttribute('aria-expanded', 'false');
    // A closed choice keeps its group closed across the next route change.
    await toggle(page, 'Configuration').click();
    await sidebarNav(page).getByRole('link', { name: 'Evaluations', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Evaluations');
    await expect(toggle(page, 'Configuration')).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle(page, 'Records')).toHaveAttribute('aria-expanded', 'true');
  });

  // @spec UI-NAV-SHELL-042
  test('opens the Configuration group when the Administrator lands on SLA governance', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openShell(page, { role: 'administrator', path: '#/governance' });
    await expect(toggle(page, 'Configuration')).toHaveAttribute('aria-expanded', 'true');
    await expect(sidebarNav(page).getByRole('link', { name: 'SLA governance', exact: true })).toBeInViewport({ ratio: 1 });
    expect(await navFits(page)).toBe(true);
  });

  // @spec UI-NAV-SHELL-043
  test('keeps plain group labels and every item for the roles whose navigation fits at 1440x900, and for the Administrator on a tall screen', async ({ page }) => {
    for (const [role, viewport] of [
      ['qas', { width: 1440, height: 900 }],
      ['qa_lead', { width: 1440, height: 900 }],
      ['ops_personnel', { width: 1440, height: 900 }],
      ['ops_lead', { width: 1440, height: 900 }],
      ['program_director', { width: 1440, height: 900 }],
      ['administrator', { width: 1440, height: 1200 }],
    ]) {
      await page.setViewportSize(viewport);
      await openShell(page, { role, path: '#/work' });
      await expect(sidebarNav(page).locator('button[aria-expanded]'), role).toHaveCount(0);
      expect(await navFits(page), role).toBe(true);
      if (role === 'administrator') await expect(sidebarNav(page).getByRole('link')).toHaveCount(20);
    }
  });

  // @spec UI-NAV-SHELL-043
  test('lists every Administrator item in the icon rail with no disclosure', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openShell(page, { role: 'administrator', path: '#/work' });
    await collapseButton(page).click();
    await expect(sidebarNav(page).locator('button[aria-expanded]')).toHaveCount(0);
    await expect(sidebarNav(page).getByRole('link')).toHaveCount(20);
    await expandButton(page).click();
  });

  // @spec UI-NAV-SHELL-043
  test('lists every Administrator item in the navigation drawer with no disclosure, on a short narrow screen', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    await openShell(page, { role: 'administrator', path: '#/work' });
    await drawerButton(page).click();
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('button[aria-expanded]')).toHaveCount(0);
    await expect(drawer.getByRole('navigation').getByRole('link')).toHaveCount(20);
  });
});
