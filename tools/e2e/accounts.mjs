// Built-in accounts mode: first-time setup code, creating users, per-project access, closing accounts, password change and sign out.
export const args = ['-identity', 'accounts'], waitFor = '.gate';

export default async t => {
  t.expect = /status of 401/;
  // Unauthenticated /api/library is refused while /api/about prompts setup.
  t.ok((await fetch(t.base + 'api/library')).status === 401, 'unauthenticated API is refused');
  const m = /setup code is ([A-Z0-9-]+)/i.exec(t.serverLog());
  t.ok(!!m, 'setup code printed in server log');
  const code = m[1];

  // Setup administrator Ida.
  await t.fill('Setup code', code);
  await t.fill('Name', 'Ida');
  await t.fill('Password', 'long enough');
  await t.click('Make the account');
  await t.page.waitForSelector('nav');
  t.ok((await t.text('.top')).includes('Ida'), 'signed in as first administrator');

  // Create project Studio and drawing Poster inside it.
  await t.click('Project', '.top button');
  await t.click('New project…', '[role="menuitem"]');
  await t.fill('Name of the new project', 'Studio');
  await t.click('Add');
  await t.room('Draw');
  await t.fill('Name', 'Poster');
  await t.click('Start drawing');
  await t.page.waitForSelector('.stage canvas');
  await t.state('Saved');

  // Administrator creates member Ben.
  await t.click('Account');
  await t.click('People on this server…');
  await t.page.waitForSelector('[role="dialog"][aria-label="People on this server"]');
  await t.fill('New account name', 'Ben');
  await t.fill('First password', 'ben password');
  await t.click('Add account');
  await t.until(async () => (await t.text('.acct-list')).includes('Ben'));
  t.ok((await t.text('.acct-list')).includes('Ben'), 'new account appears in list');
  await t.key('Escape');

  // Grant Ben viewer role on Studio (he appears automatically in the roster).
  await t.click('Project', '.top button');
  await t.click('People in Studio…', '[role="menuitem"]');
  await t.page.waitForSelector('[role="dialog"][aria-label="People in Studio"]');
  await t.until(() => t.page.evaluate(() => !!document.querySelector('[aria-label="Role for Ben"]')));
  await t.page.select('[aria-label="Role for Ben"]', 'viewer');
  await t.sleep(150);
  await t.key('Escape');
  await t.shot('accounts-admin');

  // Second user Ben signs in and sees Studio Poster in read-only mode.
  const ben = await t.another();
  t.ok(await ben.page.evaluate(() => !!document.querySelector('.gate')), 'second user starts on sign-in gate');
  await ben.fill('Name', 'Ben');
  await ben.fill('Password', 'ben password');
  await ben.click('Sign in');
  await ben.page.waitForSelector('nav');
  await ben.click('Poster');
  await ben.page.waitForSelector('.stage canvas');
  t.ok((await ben.text('.lookbar')).includes('You may look'), 'viewer opens shared drawing read-only');
  await ben.shot('accounts-viewer');

  // Closing Ben's account signs Ben out cleanly.
  await t.click('Account');
  await t.click('People on this server…');
  await t.page.waitForSelector('[role="dialog"][aria-label="People on this server"]');
  await t.click('Close', '.acct-list button');
  await t.click('Close it');
  await t.key('Escape');
  await ben.page.bringToFront();
  t.ok(await ben.until(() => ben.page.evaluate(() => !!document.querySelector('.gate')), 6000), 'closed account returns to sign-in gate');
  await ben.leave();
  await t.page.bringToFront();

  // Ida changes password and signs out cleanly.
  await t.click('Account');
  await t.click('Change password…');
  await t.fill('Current password', 'long enough');
  await t.click('Next');
  await t.fill('New password (at least eight characters)', 'even longer password');
  await t.click('Change');
  await t.sleep(200);
  await t.click('Account');
  await t.click('Sign out');
  await t.until(() => t.page.evaluate(() => !!document.querySelector('.gate')), 6000);
  await t.fill('Name', 'Ida');
  await t.fill('Password', 'even longer password');
  await t.click('Sign in');
  await t.page.waitForSelector('nav');
  t.ok((await t.text('.top')).includes('Ida'), 'signed back in with new password');
};
