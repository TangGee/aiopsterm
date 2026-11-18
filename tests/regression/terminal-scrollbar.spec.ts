import { test, expect } from './support/desktop'

test('Linux shell scrollback exposes a draggable scrollbar and restores it after alternate screen', async ({ desktop }) => {
  test.skip(process.platform !== 'linux', 'Exercises the Linux shell and terminal scrollback.')
  await desktop.localTerminal()
  const { page } = desktop
  const host = page.locator('.terminal-pane.active .threaded-terminal-host')
  const bar = host.locator('.threaded-terminal-scrollbar')
  const thumb = host.locator('.threaded-terminal-scrollbar-thumb')
  const value = async () => Number(await bar.getAttribute('aria-valuenow'))
  const maximum = async () => Number(await bar.getAttribute('aria-valuemax'))
  const command = async (text: string) => {
    await host.locator('.threaded-terminal-input').focus()
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
  }

  await expect.poll(maximum).toBe(0)
  await expect(thumb).toHaveCSS('opacity', '0')
  await command("printf 'SCROLL_ROW_%s\\n' {1..200}")
  await expect.poll(() => desktop.replay()).toMatch(/(?:^|[\r\n])SCROLL_ROW_200[\r\n]/)
  await expect.poll(maximum).toBeGreaterThan(100)
  await expect(thumb).toHaveCSS('opacity', '1')
  const bottom = await maximum()
  await expect.poll(value).toBe(bottom)
  const trackBox = (await bar.boundingBox())!
  const thumbBox = (await thumb.boundingBox())!
  expect(thumbBox.width).toBeGreaterThan(0)
  expect(thumbBox.height).toBeLessThan(trackBox.height)
  await page.mouse.move(thumbBox.x + thumbBox.width / 2, thumbBox.y + thumbBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(thumbBox.x + thumbBox.width / 2, trackBox.y + thumbBox.height / 2 + 3, { steps: 8 })
  await page.mouse.up()
  await expect.poll(value).toBeLessThan(bottom / 2)
  await host.hover()
  const beforeWheel = await value()
  await page.mouse.wheel(0, 200)
  await expect.poll(value).toBeGreaterThan(beforeWheel)

  // Enter and leave a real alternate screen through the PTY. Its lack of
  // scrollback must not destroy the shell's retained history.
  await command("printf '\\033[?1049h\\033[2J\\033[HALTERNATE_READY'; read -r; printf '\\033[?1049l'")
  await expect.poll(maximum).toBe(0)
  await expect(thumb).toHaveCSS('opacity', '0')
  await page.keyboard.press('Enter')
  await expect.poll(maximum).toBeGreaterThanOrEqual(bottom)
  await expect(thumb).toHaveCSS('opacity', '1')
  await expect.poll(async () => (await maximum()) - (await value())).toBe(0)
})
