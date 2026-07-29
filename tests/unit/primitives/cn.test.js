// cn(): twMerge(clsx(...)) so caller classes override defaults deterministically.
import { describe, it, expect } from 'vitest';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { cn } from '@/ui/cn';

describe('cn', () => {
  // @spec UI-DS-PRIM-002
  it('joins conditional class inputs the way clsx does', () => {
    expect(cn('a', false && 'b', null, undefined, { c: true, d: false }, ['e', ['f']])).toBe(
      'a c e f',
    );
  });

  // @spec UI-DS-PRIM-002
  it('lets a later caller class override a conflicting default class', () => {
    expect(cn('px-2 py-1', 'px-4')).toBe('py-1 px-4');
    expect(cn('h-9 rounded-md', 'h-8')).toBe('rounded-md h-8');
    expect(cn('p-5', { 'p-0': true })).toBe('p-0');
  });

  // @spec UI-DS-PRIM-002
  it('is exactly twMerge(clsx(...)) for any input', () => {
    const inputs = [
      ['inline-flex h-9 px-4', 'h-10', { 'px-3': true }],
      ['border border-control', undefined, 'border-0'],
      [['text-sm font-medium'], 'font-semibold', false],
      ['rounded-md', ['rounded-lg', { hidden: false }]],
    ];
    for (const args of inputs) {
      expect(cn(...args)).toBe(twMerge(clsx(...args)));
    }
  });

  // @spec UI-DS-PRIM-018
  it('treats the type-scale classes as font sizes: a colour class never removes one, a later size replaces it', () => {
    const TYPE_SCALE = ['display', 'h1', 'h2', 'h3', 'body', 'body-strong', 'small', 'caption', 'overline'];
    for (const name of TYPE_SCALE) {
      const merged = cn(`text-${name}`, 'text-muted').split(' ');
      expect(merged, `text-${name} with text-muted`).toEqual(expect.arrayContaining([`text-${name}`, 'text-muted']));
      expect(cn(`text-${name}`, 'text-brand', 'text-text').split(' '), `text-${name} with two colours`).toEqual([`text-${name}`, 'text-text']);
      expect(cn('text-sm', `text-${name}`), `text-sm then text-${name}`).toBe(`text-${name}`);
      expect(cn(`text-${name}`, 'text-sm'), `text-${name} then text-sm`).toBe('text-sm');
    }
    expect(cn('text-caption', 'text-small')).toBe('text-small');
  });

  // @spec UI-DS-PRIM-002
  it('returns an empty string when no class applies', () => {
    expect(cn()).toBe('');
    expect(cn(false, null, undefined, { a: false })).toBe('');
  });
});
