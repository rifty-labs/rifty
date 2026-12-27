import { expect } from '@playwright/test';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const editor = '.monaco-editor .view-lines';

export async function browseFiles(page) {
  const files = page.getByRole('region', { name: 'Project files' });
  await expect(files).toBeVisible();
  await expect(files).toHaveCSS('color', 'rgb(40, 50, 100)');
  const src = files.locator('summary').filter({ hasText: /^src$/u });
  await expect(button(files, 'message.ts')).toBeVisible();
  await src.press('Enter');
  await expect(button(files, 'message.ts')).toBeHidden();
  await src.press('Enter');
  await button(files, 'main.ts').press('Enter');
  await expect(page.locator(editor)).toContainText('render(message)');
}

export async function protectDirtyFile(page) {
  const files = page.getByRole('region', { name: 'Project files' });
  for (const name of ['New file', 'Rename', 'Delete', 'main.ts'])
    await expect(button(files, name)).toBeDisabled();
  // Directory browsing is still safe while Monaco owns unsaved edits.
  const src = files.locator('summary').filter({ hasText: /^src$/u });
  await src.press('Enter');
  await expect(button(files, 'main.ts')).toBeHidden();
  await src.press('Enter');
}

export async function rejectOverwrite(page, note) {
  const files = page.getByRole('region', { name: 'Project files' });
  for (const action of ['New file', 'Rename']) {
    await button(files, action).click();
    const input = files.getByRole('textbox', { name: 'File name', exact: true });
    await input.fill('index.html');
    await input.press('Enter');
    await expect(files.getByRole('alert')).toContainText('/index.html already exists');
    await expect(button(files, 'note.txt')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator(editor)).toHaveText(note);
  }
  await button(files, 'Delete').click();
  await expect(files.getByText(/Delete \/note\.txt\?/u)).toBeVisible();
  await button(files, 'Cancel').click();
  await expect(button(files, 'Confirm delete')).toHaveCount(0);
  await expect(button(files, 'note.txt')).toBeVisible();
}

export async function nestedCreation(page) {
  const files = page.getByRole('region', { name: 'Project files' });
  await button(files, 'New file').click();
  const input = files.getByRole('textbox', { name: 'File name', exact: true });
  for (const [name, message] of [
    ['src/../outside.txt', 'Enter a valid file name'],
    ['missing/example.ts', 'Choose an existing source directory'],
  ]) {
    await input.fill(name);
    await input.press('Enter');
    await expect(files.getByRole('alert')).toContainText(message);
  }
  const src = files
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: /^src$/u }) });
  await src.locator('summary').press('Enter');
  await input.fill('src/example.ts');
  await input.press('Enter');
  await expect(button(src, 'example.ts')).toBeVisible();
  await expect(button(src, 'example.ts')).toHaveAttribute('aria-current', 'true');
  await button(files, 'Delete').click();
  await expect(files.getByText(/Delete \/src\/example\.ts\?/u)).toBeVisible();
  await button(files, 'Confirm delete').click();
  await expect(button(src, 'example.ts')).toHaveCount(0);
}

export async function guestWriteDuringDelete(page, bytes) {
  const files = page.getByRole('region', { name: 'Project files' });
  await button(files, 'Delete').click();
  const changed = [...Buffer.from('guest update')];
  expect(await bytes('PUT')).toEqual(changed);
  await expect(files.getByRole('status')).toContainText('/file.txt changed');
  await expect(button(files, 'Delete')).toBeDisabled();
  await expect(button(files, 'Rename')).toBeDisabled();
  await button(files, 'Confirm delete').click();
  await expect(files.getByRole('alert')).toContainText('/file.txt changed');
  expect(await bytes()).toEqual(changed);
  await expect(page.locator(editor)).toContainText('guest update');
  await button(files, 'file.txt').click();
  await expect(page.locator(editor)).toContainText('guest update');
}
