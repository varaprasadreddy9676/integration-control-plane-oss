import type React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { listEmptyState } from '../components/common/listEmptyState';

describe('listEmptyState', () => {
  it('names the object when the list has never had one', () => {
    const state = listEmptyState({ entity: 'event rule', plural: 'event rules', hint: 'Create one to start.' });

    expect(state.title).toBe('No event rules yet');
    expect(state.description).toBe('Create one to start.');
    expect(state.action).toBeUndefined();
  });

  it('offers a create action for an empty list', () => {
    const onCreate = vi.fn();
    const state = listEmptyState({ entity: 'alert', onCreate, createLabel: 'New alert' });

    render(state.action as React.ReactElement);
    expect(state.title).toBe('No alerts yet');
    expect(screen.getByRole('button', { name: 'New alert' })).toBeInTheDocument();
  });

  it('explains a filtered empty list and offers to clear the filters', () => {
    const onClearFilters = vi.fn();
    const state = listEmptyState({ entity: 'event rule', plural: 'event rules', hasFilters: true, onClearFilters });

    render(state.action as React.ReactElement);
    expect(state.title).toBe('No event rules match these filters');
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
    screen.getByRole('button', { name: 'Clear filters' }).click();
    expect(onClearFilters).toHaveBeenCalled();
  });

  it('is plural-safe for a one-word entity', () => {
    expect(listEmptyState({ entity: 'template' }).title).toBe('No templates yet');
  });
});
