import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Upload } from './Upload';

const json = new File(['{}'], 'export.JSON', { type: '' });
const image = new File(['x'], 'photo.png', { type: 'image/png' });

const setup = () => {
  const beforeUpload = vi.fn(() => false);
  render(
    <Upload.Dragger accept=".json,application/json" beforeUpload={beforeUpload} showUploadList={false}>
      <span>Select or drop a file</span>
    </Upload.Dragger>
  );
  const trigger = screen.getByRole('button', { name: 'Select or drop a file' });
  return { beforeUpload, trigger, input: document.querySelector<HTMLInputElement>('input[type="file"]')! };
};

describe('Upload.Dragger', () => {
  it('opens the file picker from the keyboard', async () => {
    const user = userEvent.setup();
    const { input } = setup();
    const open = vi.spyOn(input, 'click');
    await user.tab();
    await user.keyboard('{Enter}');
    expect(open).toHaveBeenCalledOnce();
  });

  it('hands over the chosen file, and the same file again', async () => {
    const user = userEvent.setup();
    const { beforeUpload, input } = setup();
    await user.upload(input, json);
    await user.upload(input, json);
    expect(beforeUpload).toHaveBeenCalledTimes(2);
    expect(beforeUpload).toHaveBeenLastCalledWith(json);
  });

  it('takes the first dropped file of an accepted type', () => {
    const { beforeUpload, trigger } = setup();
    fireEvent.drop(trigger, { dataTransfer: { files: [image, json] } });
    expect(beforeUpload).toHaveBeenCalledOnce();
    expect(beforeUpload).toHaveBeenCalledWith(json);
  });

  it('ignores a dropped file of another type', () => {
    const { beforeUpload, trigger } = setup();
    fireEvent.drop(trigger, { dataTransfer: { files: [image] } });
    expect(beforeUpload).not.toHaveBeenCalled();
  });
});
