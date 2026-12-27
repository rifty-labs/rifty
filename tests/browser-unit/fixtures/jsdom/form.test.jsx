import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { Form } from './form.jsx';

test('a click', async () => {
  render(<Form />);
  await userEvent.click(screen.getByText('clicked 0'));
  expect(screen.getByText('clicked 1')).toBeInstanceOf(HTMLButtonElement);
});

test('typing, submitting, an effect', async () => {
  const onSend = vi.fn();
  const { container } = render(<Form onSend={onSend} />);
  await userEvent.type(screen.getByLabelText('name'), 'Ann');
  await userEvent.click(screen.getByText('send'));
  expect(onSend).toHaveBeenCalledWith('Ann');
  await screen.findByText('loaded');
  expect(container).toMatchSnapshot();
});

test('fails: the wrong value', () => {
  render(<Form />);
  expect(screen.getByRole('textbox').value).toBe('Bob');
});

test('fails: no such element', () => {
  render(<Form />);
  screen.getByText('absent');
});
