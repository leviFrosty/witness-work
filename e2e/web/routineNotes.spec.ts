import { expect, readStoreRow, test } from './fixtures'

test.use({
  colorScheme: 'dark',
  preferences: {
    routineEnabled: true,
    routineHabits: ['worship'],
    worshipDay: null,
  },
})

test('Family worship notes stay with their week without checking it off', async ({
  app,
}) => {
  const habit = app.getByTestId('routine-habit-worship')
  await habit.click()
  const editor = app.getByRole('textbox', { name: /Family worship/ })
  const save = async (text: string) => {
    await editor.fill(text)
    await app.getByTestId('note-editor-done').click()
    await expect(editor).toBeHidden()
  }

  await app.getByTestId('routine-current-note-add').click()
  await save('Read Psalm 23')
  await expect(app.getByTestId('routine-current-note')).toContainText(
    'Read Psalm 23'
  )

  const browse = app.getByTestId('routine-notes-browse')
  const sheet = app.getByTestId('routine-notes-sheet')
  await browse.click()
  await sheet.getByRole('button', { name: /Next week/ }).click()
  await save('Prepare a quiz')
  await browse.click()
  await app.getByTestId('routine-notes-tab-past').click()
  await sheet.getByRole('button', { name: /Last week/ }).click()
  await save('Discussed kindness')

  const card = app.getByTestId('routine-notes-card')
  await card.getByText('Discussed kindness').click()
  await expect(editor).toContainText('Discussed kindness')
  await save('Discussed kindness together')
  await expect(card).toContainText('Discussed kindness together')
  await expect(card).toContainText('Prepare a quiz')

  const routine = async () => {
    const row = await readStoreRow(app, 'mmkv.default', 'routine')
    return JSON.parse(String(row)).state
  }
  await expect.poll(routine).toMatchObject({
    routineEntries: [],
    routineNotes: expect.arrayContaining([
      expect.objectContaining({ note: 'Read Psalm 23' }),
      expect.objectContaining({ note: 'Prepare a quiz' }),
      expect.objectContaining({ note: 'Discussed kindness together' }),
    ]),
  })
  expect((await routine()).routineNotes).toHaveLength(3)
})
