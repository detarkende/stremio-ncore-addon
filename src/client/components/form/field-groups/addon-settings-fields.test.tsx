import { render } from '@client/test-utils/render';
import type { DownloadTarget } from '@server/exports';

import { useAppForm } from '../index';
import { AddonSettingsFields } from './addon-settings-fields';

function AddonSettingsHarness({
  downloadTarget,
  hasTorboxApiKey,
}: {
  downloadTarget: DownloadTarget;
  hasTorboxApiKey?: boolean;
}) {
  const form = useAppForm({
    defaultValues: {
      localIp: '192.168.1.5',
      remoteUrl: '',
      deleteAfterHitnrun: { enabled: false, cron: '0 2 * * *' },
      downloadTarget,
      torboxApiKey: '',
    },
  });
  return (
    <AddonSettingsFields
      form={form}
      fields={{
        localIp: 'localIp',
        remoteUrl: 'remoteUrl',
        deleteAfterHitnrun: 'deleteAfterHitnrun',
        downloadTarget: 'downloadTarget',
        torboxApiKey: 'torboxApiKey',
      }}
      hasTorboxApiKey={hasTorboxApiKey}
    />
  );
}

describe('AddonSettingsFields', () => {
  it('shows the download target select', async () => {
    const screen = await render(<AddonSettingsHarness downloadTarget="local" />);

    expect(screen.getByText('Download target', { exact: true })).toBeVisible();
  });

  it('hides key field in local mode', async () => {
    const screen = await render(<AddonSettingsHarness downloadTarget="local" />);

    expect(screen.getByLabelText('TorBox API key').query()).toBeNull();
  });

  it('shows password key field when TorBox selected', async () => {
    const screen = await render(<AddonSettingsHarness downloadTarget="torbox" />);

    const input = screen.getByLabelText('TorBox API key');
    await expect.element(input).toBeVisible();
    expect(input.element().getAttribute('type')).toBe('password');
    expect(screen.getByText('Find it at torbox.app/settings.')).toBeVisible();
  });

  it('shows keep-existing hint when a key is saved', async () => {
    const screen = await render(
      <AddonSettingsHarness downloadTarget="torbox" hasTorboxApiKey />,
    );

    await expect
      .element(screen.getByText('A key is saved. Leave empty to keep it.'))
      .toBeVisible();
  });
});
