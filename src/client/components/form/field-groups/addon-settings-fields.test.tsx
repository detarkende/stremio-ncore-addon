import { render } from '@client/test-utils/render';
import { updateConfigSchema } from '@server/schemas/config.schema';

import { useAppForm } from '../index';
import { AddonSettingsFields } from './addon-settings-fields';

function TestForm() {
  const form = useAppForm({
    defaultValues: {
      localIp: '127.0.0.1',
      remoteUrl: '',
      deleteAfterHitnrun: { enabled: true, cron: '0 2 * * *' },
    },
    validators: { onChange: updateConfigSchema },
  });

  return (
    <AddonSettingsFields
      form={form}
      fields={{
        localIp: 'localIp',
        remoteUrl: 'remoteUrl',
        deleteAfterHitnrun: 'deleteAfterHitnrun',
      }}
    />
  );
}

describe('AddonSettingsFields', () => {
  it('updates the cron description and handles invalid expressions', async () => {
    const screen = await render(<TestForm />);
    const cron = screen.getByRole('textbox', { name: 'Cron schedule' });

    await expect.element(screen.getByText('At 02:00', { exact: true })).toBeVisible();
    await cron.fill('0 9 1 * 1');
    await expect
      .element(
        screen.getByText('At 09:00, on day 1 of the month, only on Monday', {
          exact: true,
        }),
      )
      .toBeVisible();

    await cron.fill('invalid');
    await expect
      .element(screen.getByText('Enter a valid cron expression.'))
      .toBeVisible();
    await expect.element(screen.getByText('Invalid cron expression')).toBeVisible();
    await expect
      .element(screen.getByText('At 02:00', { exact: true }))
      .not.toBeInTheDocument();

    await cron.fill('');
    await expect
      .element(screen.getByText('Enter a valid cron expression.'))
      .toBeVisible();

    await cron.fill('0 2 * * *');
    await expect.element(screen.getByText('At 02:00', { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText('Enter a valid cron expression.'))
      .not.toBeInTheDocument();
  });

  it('hides the cron field when the schedule is disabled', async () => {
    const screen = await render(<TestForm />);

    await screen.getByText("Enable delete after hit'n'run").click();
    await expect
      .element(screen.getByRole('textbox', { name: 'Cron schedule' }))
      .not.toBeInTheDocument();
  });
});
