import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from './App'
import type { RemoteGame } from './cloud'

// Stand-in for Google sign-in and the account backup (no network in tests)
const cloud = vi.hoisted(() => ({
  account: null as { id: string; email: string | null } | null,
  remote: [] as RemoteGame[],
  pushed: [] as RemoteGame[][],
  listener: null as ((a: { id: string; email: string | null } | null) => void) | null,
  /** Sign in or out as if the user did it in another tab or came back from Google. */
  become(next: { id: string; email: string | null } | null) {
    this.account = next
    this.listener?.(next)
  },
}))
vi.mock('./cloud', () => ({
  watchAccount: (listener: (a: typeof cloud.account) => void) => {
    cloud.listener = listener
    listener(cloud.account)
    return () => {}
  },
  signInWithGoogle: vi.fn(async () => {}),
  signOut: vi.fn(async () => cloud.become(null)),
  deleteAccount: vi.fn(async () => cloud.become(null)),
  pullGames: vi.fn(async () => cloud.remote),
  pushGames: vi.fn(async (games: RemoteGame[]) => {
    cloud.pushed.push(games)
  }),
}))
import { resetDbForTests } from './storage'

const SYLLABLES: Record<string, string[]> = {
  อาหาร: ['อา', 'หาร'],
  อารบิก: ['อาร', 'บิก'],
  บิกินี: ['บิ', 'กิ', 'นี'],
  ไปรษณีย์: ['ไป', 'รษ', 'ณีย์'],
  มหา: ['ม', 'หา'],
  หาดทราย: ['หาด', 'ทราย'],
  ทรายทอง: ['ทราย', 'ทอง'],
  กาแฟ: ['กา', 'แฟ'],
  ทะเล: ['ทะ', 'เล'],
  กาแป: ['กา', 'แป'],
}

beforeEach(async () => {
  localStorage.clear()
  cloud.account = null
  cloud.remote = []
  cloud.pushed = []
  cloud.listener = null
  resetDbForTests()
  globalThis.indexedDB = new IDBFactory()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const { text } = JSON.parse(String(init?.body)) as { text: string }
      return {
        ok: true,
        json: async () => ({ syllables: SYLLABLES[text] ?? [text] }),
      }
    }),
  )
})

/** Render the app and wait until it has loaded the saved games. */
async function renderApp() {
  const view = render(<App />)
  await waitFor(() => expect(screen.queryByText('กำลังโหลด…')).not.toBeInTheDocument())
  return view
}

/** Open a word's ⋯ menu and pick an action ('แก้คำ', 'ตัดสิน' or 'ชาเลนจ์'). */
function pick(action: string, word: string) {
  fireEvent.click(screen.getByRole('button', { name: `ตัวเลือก ${word}` }))
  fireEvent.click(screen.getByRole('button', { name: `${action} ${word}` }))
}

async function startWith(names: string) {
  await renderApp()
  fireEvent.change(screen.getByLabelText('ผู้เล่น'), { target: { value: names } })
  fireEvent.click(screen.getByRole('button', { name: 'เริ่มเกม' }))
}

async function submit(word: string) {
  fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: word } })
  fireEvent.click(screen.getByRole('button', { name: 'ส่ง' }))
  await waitFor(() => expect(screen.getByLabelText(/^คำของ/)).toHaveValue(''))
}

describe('judge app', () => {
  it('blocks starting with repeated names', async () => {
    await renderApp()
    fireEvent.change(screen.getByLabelText('ผู้เล่น'), { target: { value: 'ออย\nบีม\nออย' } })

    expect(screen.getByText('ชื่อซ้ำ: ออย')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'เริ่มเกม' })).toBeDisabled()
  })

  it('moves the turn after a word and lists it with its syllables', async () => {
    await startWith('ออย\nบีม')
    expect(screen.getByText('ออย', { selector: 'strong' })).toBeInTheDocument()

    await submit('มหา')

    expect(screen.getByText('บีม', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText('ม | หา')).toBeInTheDocument()
  })

  it('puts the player out straight away on a repeated syllable and says why', async () => {
    await startWith('ออย\nบีม\nเจ')
    await submit('หาดทราย')
    await submit('ทรายทอง')

    const notice = screen.getByRole('status', { name: '' })
    expect(within(notice).getByRole('heading', { name: 'บีม ตกรอบ' })).toBeInTheDocument()
    expect(within(notice).getByText('“ทราย” ซ้ำกับ คำที่ 1 “หาดทราย” ของ ออย')).toBeInTheDocument()
    expect(screen.getByText('เจ', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText('นับ 1 คำ')).toBeInTheDocument()
    // once in the notice, once in the word list
    expect(screen.getAllByText('“ทราย” ซ้ำกับ คำที่ 1 “หาดทราย” ของ ออย')).toHaveLength(2)

    await submit('กาแฟ')
    expect(screen.queryByRole('heading', { name: 'บีม ตกรอบ' })).not.toBeInTheDocument()
  })

  it('shows the winner with the reason for the last elimination', async () => {
    await startWith('ออย\nบีม')
    await submit('หาดทราย')
    // the last word ends the game, so the input disappears instead of clearing
    fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: 'ทรายทอง' } })
    fireEvent.click(screen.getByRole('button', { name: 'ส่ง' }))

    expect(await screen.findByRole('heading', { name: /^ออย ชนะ/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'บีม ตกรอบ' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^รอบถัดไป \(2\/4\)/ }))
    expect(screen.getByText('ยังไม่มีคำในรอบนี้')).toBeInTheDocument()
  })

  it('lets the judge correct the split before sending', async () => {
    await startWith('ออย\nบีม')
    fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: 'ไปรษณีย์' } })
    expect(await screen.findByText('ไป | รษ | ณีย์')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'แก้การแยก' }))
    const splitInput = screen.getByLabelText(/แก้การแยกพยางค์/)
    expect(splitInput).toHaveValue('ไป รษ ณีย์')

    fireEvent.change(splitInput, { target: { value: 'ไปร ษ ณีย์' } })
    expect(screen.getByText('ไปร | ษ | ณีย์')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'ส่ง' }))

    const list = await screen.findByRole('list', { name: 'คำในรอบนี้' })
    expect(within(list).getByText('ไปร | ษ | ณีย์')).toBeInTheDocument()
    expect(within(list).getByText('แยกเอง')).toBeInTheDocument()
    expect(screen.queryByLabelText(/แก้การแยกพยางค์/)).not.toBeInTheDocument()
  })

  it('drops a correction when the word itself changes', async () => {
    await startWith('ออย\nบีม')
    fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: 'ไปรษณีย์' } })
    await screen.findByText('ไป | รษ | ณีย์')
    fireEvent.click(screen.getByRole('button', { name: 'แก้การแยก' }))

    fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: 'กาแฟ' } })

    expect(screen.queryByLabelText(/แก้การแยกพยางค์/)).not.toBeInTheDocument()
  })

  it('undoes the last word, bringing back a player who went out on it', async () => {
    await startWith('ออย\nบีม\nเจ')
    expect(screen.getByRole('button', { name: /^ย้อนกลับ/ })).toBeDisabled()
    await submit('หาดทราย')
    await submit('ทรายทอง')
    expect(screen.getByRole('heading', { name: 'บีม ตกรอบ' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^ย้อนกลับ/ }))

    expect(screen.queryByRole('heading', { name: 'บีม ตกรอบ' })).not.toBeInTheDocument()
    expect(screen.getByText('บีม', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.queryByLabelText(/ตกรอบ/)).not.toBeInTheDocument()
  })

  it('can undo from the winner screen back into the round', async () => {
    await startWith('ออย\nบีม')
    await submit('หาดทราย')
    fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: 'ทรายทอง' } })
    fireEvent.click(screen.getByRole('button', { name: 'ส่ง' }))
    await screen.findByRole('heading', { name: /^ออย ชนะ/ })

    fireEvent.click(screen.getByRole('button', { name: /^ย้อนกลับ/ }))

    expect(screen.queryByRole('heading', { name: /^ออย ชนะ/ })).not.toBeInTheDocument()
    expect(screen.getByText('บีม', { selector: 'strong' })).toBeInTheDocument()
  })

  it('corrects an earlier word, shows what changes, then applies it', async () => {
    await startWith('ชช\nลล\nมม')
    await submit('อาหาร')
    await submit('อารบิก')
    await submit('บิกินี')

    pick('แก้คำ', 'อารบิก')
    const field = screen.getByLabelText(/แก้การแยก “อารบิก”/)
    expect(field).toHaveValue('อาร บิก')

    fireEvent.change(field, { target: { value: 'อา ร บิก' } })
    expect(screen.getByText('ลล ตกรอบที่คำ “อารบิก” (“อา” ซ้ำกับ คำที่ 1 “อาหาร” ของ ชช)')).toBeInTheDocument()
    expect(screen.getByText('ย้อนกลับไปตาของ มม · ลบ 1 คำหลังจากนั้น: บิกินี')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }))

    expect(screen.getByRole('heading', { name: 'ลล ตกรอบ' })).toBeInTheDocument()
    expect(screen.getByText('มม', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText('พยางค์ซ้ำ')).toBeInTheDocument()
    expect(screen.queryByText('บิกินี')).not.toBeInTheDocument()
  })

  it('lets the judge put the current player out as not a noun, and undo it', async () => {
    await startWith('ออย\nบีม\nเจ')
    await submit('กาแฟ')
    fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: 'วิ่ง' } })

    fireEvent.click(screen.getByRole('button', { name: 'ไม่ใช่คำนาม' }))

    expect(screen.getByRole('heading', { name: 'บีม ตกรอบ' })).toBeInTheDocument()
    expect(screen.getByText('“วิ่ง” ไม่ใช่คำนาม', { selector: '.banner p' })).toBeInTheDocument()
    expect(screen.getByText('เจ', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByLabelText(/^คำของ/)).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'ตัวเลือก วิ่ง' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^ย้อนกลับ/ }))
    expect(screen.getByText('บีม', { selector: 'strong' })).toBeInTheDocument()
  })

  it('needs a typed word before the judge can decide', async () => {
    await startWith('ออย\nบีม')
    expect(screen.getByRole('button', { name: 'คำต้องห้าม' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: 'คำหยาบ' } })
    fireEvent.click(screen.getByRole('button', { name: 'คำต้องห้าม' }))

    expect(screen.getByRole('heading', { name: /^บีม ชนะ/ })).toBeInTheDocument()
    expect(screen.getByText('“คำหยาบ” คำต้องห้าม', { selector: '.banner p' })).toBeInTheDocument()
  })

  it('rules an earlier word out and rewinds to it after confirming', async () => {
    await startWith('ชช\nลล\nมม')
    await submit('อาหาร')
    await submit('บิกินี')
    await submit('กาแฟ')

    pick('ตัดสิน', 'บิกินี')
    expect(screen.getByRole('button', { name: 'ยืนยัน' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'คำต้องห้าม' , pressed: false }))
    expect(screen.getByText('ย้อนกลับไปตาของ มม · ลบ 1 คำหลังจากนั้น: กาแฟ')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'ยืนยัน' }))

    expect(screen.getByRole('heading', { name: 'ลล ตกรอบ' })).toBeInTheDocument()
    expect(screen.getByText('“บิกินี” คำต้องห้าม', { selector: '.banner p' })).toBeInTheDocument()
    expect(screen.getByText('มม', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.queryByText('กาแฟ')).not.toBeInTheDocument()
  })

  it('changes the reason of a ruling, then takes the ruling back', async () => {
    await startWith('ชช\nลล\nมม')
    await submit('อาหาร')
    await submit('บิกินี')
    pick('ตัดสิน', 'บิกินี')
    fireEvent.click(screen.getByRole('button', { name: 'คำต้องห้าม', pressed: false }))
    fireEvent.click(screen.getByRole('button', { name: 'ยืนยัน' }))
    await submit('กาแฟ')

    // a new reason: ลล stays out, กาแฟ stays
    pick('แก้การตัดสิน', 'บิกินี')
    fireEvent.click(screen.getByRole('button', { name: 'เปลี่ยนเป็นไม่ใช่คำนาม' }))
    fireEvent.click(screen.getByRole('button', { name: 'ยืนยัน' }))
    expect(screen.getByText('ไม่ใช่คำนาม', { selector: '.tag' })).toBeInTheDocument()
    expect(screen.queryByText('คำต้องห้าม', { selector: '.tag' })).not.toBeInTheDocument()
    expect(screen.getByText('กาแฟ', { selector: '.word' })).toBeInTheDocument()

    // taken back: บิกินี counts again, ลล is back, and the words after it go
    pick('แก้การตัดสิน', 'บิกินี')
    fireEvent.click(screen.getByRole('button', { name: 'ยกเลิกการตัดสิน' }))
    expect(screen.getByText(/ลบ 1 คำหลังจากนั้น: กาแฟ/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'ยืนยัน' }))
    expect(screen.queryByRole('heading', { name: 'ลล ตกรอบ' })).not.toBeInTheDocument()
    expect(screen.queryByText('กาแฟ', { selector: '.word' })).not.toBeInTheDocument()
    expect(screen.getByText('มม', { selector: 'strong' })).toBeInTheDocument()
  })

  it('has no judge button for not connecting: that is left to challenges', async () => {
    await startWith('ออย\nบีม\nเจ')
    await submit('กาแฟ')
    expect(screen.queryByRole('button', { name: 'ไม่เชื่อม' })).not.toBeInTheDocument()
    pick('ตัดสิน', 'กาแฟ')
    const ruling = screen.getByRole('group', { name: 'ตัดสิน “กาแฟ”' })
    expect(within(ruling).queryByRole('button', { name: 'ไม่เชื่อม' })).not.toBeInTheDocument()
  })


  describe('turn timer', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('waits for the judge on the first turn, then runs out of time', async () => {
      await startWith('ออย\nบีม\nเจ')
      vi.useFakeTimers()
      fireEvent.click(screen.getByRole('button', { name: /เริ่มจับเวลา/ }))
      expect(screen.getByRole('button', { name: 'จับเวลาใหม่' })).toBeInTheDocument()
      expect(screen.getByLabelText(/^คำของ/)).toHaveFocus()

      act(() => vi.advanceTimersByTime(3100))
      expect(screen.getByText('หมดเวลา')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'ไม่ทันเวลา' }))
      expect(screen.getByRole('heading', { name: 'ออย ตกรอบ' })).toBeInTheDocument()
      expect(screen.getByText('บีม', { selector: 'strong' })).toBeInTheDocument()
    })

    it('can restart the count at any time', async () => {
      await startWith('ออย\nบีม')
      vi.useFakeTimers()
      fireEvent.click(screen.getByRole('button', { name: /เริ่มจับเวลา/ }))
      act(() => vi.advanceTimersByTime(2000))
      fireEvent.click(screen.getByRole('button', { name: 'จับเวลาใหม่' }))
      act(() => vi.advanceTimersByTime(2000))
      expect(screen.queryByText('หมดเวลา')).not.toBeInTheDocument()

      act(() => vi.advanceTimersByTime(1100))
      expect(screen.getByText('หมดเวลา')).toBeInTheDocument()
    })

    it('starts counting on its own after a word is sent', async () => {
      await startWith('ออย\nบีม\nเจ')
      await submit('กาแฟ')
      expect(await screen.findByRole('button', { name: 'จับเวลาใหม่' })).toBeInTheDocument()
    })

    it('counts on its own after a word, but waits for the judge after someone goes out', async () => {
      await renderApp()
      fireEvent.change(screen.getByLabelText('ผู้เล่น'), { target: { value: 'ออย\nบีม\nเจ' } })
      for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole('button', { name: 'เพิ่มเวลาต่อตา' }))
      fireEvent.click(screen.getByRole('button', { name: 'เริ่มเกม' }))

      await submit('หาดทราย')
      expect(await screen.findByRole('button', { name: 'จับเวลาใหม่' })).toBeInTheDocument()

      await submit('ทรายทอง')
      expect(screen.getByRole('heading', { name: 'บีม ตกรอบ' })).toBeInTheDocument()
      expect(await screen.findByRole('button', { name: 'เริ่มจับเวลา · 5 วิ' })).toBeInTheDocument()
    })
  })

  describe('saved game', () => {
    it('picks the round back up after a reload', async () => {
      const { unmount } = await renderApp()
      fireEvent.change(screen.getByLabelText('ผู้เล่น'), { target: { value: 'ออย\nบีม\nเจ' } })
      for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole('button', { name: 'เพิ่มเวลาต่อตา' }))
      fireEvent.click(screen.getByRole('button', { name: 'เริ่มเกม' }))
      await submit('กาแฟ')
      unmount()

      await renderApp()
      expect(screen.getByText('บีม', { selector: 'strong' })).toBeInTheDocument()
      expect(screen.getByText('กา | แฟ')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: /^ย้อนกลับ/ }))
      fireEvent.click(screen.getByRole('button', { name: /^ย้อนกลับ/ }))
      expect(screen.getByRole('button', { name: 'เริ่มจับเวลา · 5 วิ' })).toBeInTheDocument()
    })

    it('can still redo after a reload, unless the round changed', async () => {
      const { unmount } = await renderApp()
      fireEvent.change(screen.getByLabelText('ผู้เล่น'), { target: { value: 'ออย\nบีม\nเจ' } })
      fireEvent.click(screen.getByRole('button', { name: 'เริ่มเกม' }))
      await submit('กาแฟ')
      await submit('ชั่วโมง')
      fireEvent.click(screen.getByRole('button', { name: 'ย้อนกลับ: ชั่วโมง' }))
      unmount()

      const second = await renderApp()
      fireEvent.click(screen.getByRole('button', { name: 'ทำซ้ำ: ชั่วโมง' }))
      expect(screen.getByText('ชั่วโมง', { selector: '.word' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'ย้อนกลับ: ชั่วโมง' }))
      await submit('ยามเย็น') // a new word: the taken-back one no longer fits
      second.unmount()

      await renderApp()
      expect(screen.queryByRole('button', { name: /^ทำซ้ำ/ })).not.toBeInTheDocument()
    })

    it('keeps a game in progress across a remount', async () => {
      await startWith('ออย\nบีม')
      await cleanupAndRender()
      expect(screen.getByText('ออย', { selector: 'strong' })).toBeInTheDocument()
    })

    it('ignores saved data it cannot read', async () => {
      localStorage.setItem('khamtongchueam.judge.v2', '{"games":[{"id":"x","round":{"players":"oops"}}]')
      await renderApp()
      expect(screen.getByLabelText('ผู้เล่น')).toHaveValue('')
    })
  })

  it('goes back to the first page and carries on with the same game', async () => {
    await startWith('ออย\nบีม')
    await submit('กาแฟ')
    fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))

    expect(screen.getByLabelText('ผู้เล่น')).toHaveValue('ออย\nบีม')
    expect(screen.getByText(/กำลังเล่น · ตาของ บีม$/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'เล่นต่อ ออย, บีม' }))
    expect(screen.getByText('กา | แฟ')).toBeInTheDocument()
  })


  describe('saved games', () => {
    it('lists a match as one row with its round and points, and ends a match early', async () => {
      await startWith('ออย\nบีม')
      await submit('หาดทราย')
      fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: 'ทรายทอง' } })
      fireEvent.click(screen.getByRole('button', { name: 'ส่ง' }))
      await screen.findByRole('heading', { name: /^ออย ชนะ/ })

      fireEvent.click(screen.getByRole('button', { name: /^รอบถัดไป \(2\/4\)/ }))
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))

      // the match shows once, as the one to carry on
      expect(screen.getByRole('heading', { name: 'เล่นต่อ' })).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'ประวัติเกม' })).not.toBeInTheDocument()
      expect(screen.getByText('รอบ 2/4 · กำลังเล่น · ตาของ ออย')).toBeInTheDocument()
      expect(screen.getByText('คะแนน: ออย 3 · บีม 1')).toBeInTheDocument()

      // finish round 2 and end the match there
      fireEvent.click(screen.getByRole('button', { name: 'เล่นต่อ ออย, บีม' }))
      fireEvent.click(screen.getByRole('button', { name: 'ไม่ทันเวลา' }))
      // nothing was said: the list says so instead of an empty line
      expect(screen.getByText('(ไม่ได้พูดคำ)')).toBeInTheDocument()
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      fireEvent.click(screen.getByRole('button', { name: 'จบแมตช์ตอนนี้' }))
      // ออย 3 + 1, บีม 1 + 3: equal totals are a tie
      expect(screen.getByRole('heading', { name: /^จบแมตช์ · เสมอ: (ออย, บีม|บีม, ออย)$/ })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'เริ่มแมตช์ใหม่' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))
      expect(screen.getByText(/^เสมอ: /)).toBeInTheDocument()
    })

    it('plays on after the last round, one round at a time', async () => {
      await startWith('ออย\nบีม')
      await submit('หาดทราย')
      fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: 'ทรายทอง' } })
      fireEvent.click(screen.getByRole('button', { name: 'ส่ง' }))
      await screen.findByRole('heading', { name: /^ออย ชนะ/ })
      // between rounds the length stays as set: go on, or end here
      expect(screen.queryByRole('button', { name: /^เล่นต่ออีก 1 รอบ/ })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /^รอบถัดไป \(2\/4\)/ }))

      // end it at round 2, then go on after all
      fireEvent.click(screen.getByRole('button', { name: 'ไม่ทันเวลา' }))
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      fireEvent.click(screen.getByRole('button', { name: 'จบแมตช์ตอนนี้' }))
      expect(screen.getByText('รอบ 2/2 จบแล้ว')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /^เล่นต่ออีก 1 รอบ · บีม เริ่ม/ }))
      expect(screen.getByText('รอบ 3/3')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'ไม่ทันเวลา' }))
      expect(screen.getByText('รอบ 3/3 จบแล้ว')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /^เล่นต่ออีก 1 รอบ/ }))
      expect(screen.getByText('รอบ 4/4')).toBeInTheDocument()
    })

    it('deletes a game after asking', async () => {
      await startWith('ออย\nบีม')
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      fireEvent.click(screen.getByRole('button', { name: 'ลบเกม ออย, บีม' }))
      expect(screen.queryByRole('button', { name: 'เล่นต่อ ออย, บีม' })).not.toBeInTheDocument()
    })

    it('carries over a game saved by the previous version', async () => {
      localStorage.setItem(
        'khamtongchueam.judge.v1',
        JSON.stringify({
          namesText: 'ออย\nบีม',
          seconds: 4,
          round: {
            players: [
              { id: 'p1', name: 'ออย' },
              { id: 'p2', name: 'บีม' },
            ],
            events: [{ type: 'word', playerId: 'p1', word: 'กาแฟ', syllables: ['กา', 'แฟ'] }],
          },
        }),
      )
      await renderApp()
      expect(screen.getByText('กา | แฟ')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'เริ่มจับเวลา · 4 วิ' })).toBeInTheDocument()
    })
  })

  it('records a lost challenge against an earlier word', async () => {
    await startWith('ออย\nบีม\nเจ')
    await submit('อาหาร')
    await submit('กาแฟ')

    // the first word has nothing before it, so it cannot be challenged
    fireEvent.click(screen.getByRole('button', { name: 'ตัวเลือก อาหาร' }))
    expect(screen.queryByRole('button', { name: 'ชาเลนจ์ อาหาร' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'ตัวเลือก อาหาร' }))
    pick('ชาเลนจ์', 'กาแฟ')
    fireEvent.click(within(screen.getByRole('group', { name: 'คนชาเลนจ์' })).getByRole('button', { name: 'เจ' }))
    fireEvent.click(screen.getByRole('button', { name: 'เชื่อม (เจ ตก)' }))
    expect(screen.getByText('เจ ตกรอบ')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'ยืนยัน' }))

    expect(screen.getByRole('heading', { name: 'เจ ตกรอบ' })).toBeInTheDocument()
    expect(screen.getAllByText(/ชาเลนจ์ คำที่ 2 “กาแฟ” ว่าไม่เชื่อม/)).toHaveLength(2)
    // it was เจ's turn, so the turn moves on
    expect(screen.getByText('ออย', { selector: 'strong' })).toBeInTheDocument()
  })

  it('a successful challenge puts the speaker out and goes back to that word', async () => {
    await startWith('ออย\nบีม\nเจ')
    await submit('อาหาร')
    await submit('กาแฟ')
    await submit('บิกินี')

    pick('ชาเลนจ์', 'กาแฟ')
    // ออย said the word before, so ออย is picked already
    expect(within(screen.getByRole('group', { name: 'คนชาเลนจ์' })).getByRole('button', { name: 'ออย' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.click(screen.getByRole('button', { name: 'ไม่เชื่อม (บีม ตก)' }))
    fireEvent.click(screen.getByRole('button', { name: 'ยืนยัน' }))

    expect(screen.getByRole('heading', { name: 'บีม ตกรอบ' })).toBeInTheDocument()
    expect(screen.getByText('“กาแฟ” ไม่เชื่อม (ชาเลนจ์โดย ออย)')).toBeInTheDocument()
    expect(screen.queryByText('บิกินี')).not.toBeInTheDocument()
  })

  it('sends the game without names a moment after it changes', async () => {
    await startWith('ออย\nบีม')
    await submit('กาแฟ')
    const fetchMock = vi.mocked(fetch)
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => url === '/api/judge/games')).toBe(true),
      { timeout: 3000 },
    )
    const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/judge/games')!
    const body = String(init?.body)
    expect(body).toContain('กาแฟ')
    expect(body).not.toMatch(/ออย|บีม/)
  })

  it('imports games from an exported file', async () => {
    await renderApp()
    const file = new File(
      [
        JSON.stringify({
          app: 'khamtongchueam-judge',
          version: 1,
          exportedAt: 1,
          games: [
            {
              id: 'imported1',
              createdAt: 1,
              updatedAt: 1,
              round: {
                players: [
                  { id: 'p1', name: 'ออย' },
                  { id: 'p2', name: 'บีม' },
                ],
                events: [{ type: 'word', playerId: 'p1', word: 'กาแฟ', syllables: ['กา', 'แฟ'] }],
              },
            },
          ],
        }),
      ],
      'games.json',
      { type: 'application/json' },
    )
    fireEvent.change(screen.getByLabelText('ไฟล์เกมที่จะนำเข้า'), { target: { files: [file] } })
    expect(await screen.findByText('นำเข้า 1 เกมใหม่')).toBeInTheDocument()
    expect(screen.getByText(/กำลังเล่น · ตาของ บีม$/)).toBeInTheDocument()
  })

  it('retries a failed send on the next open, and does not resend what arrived', async () => {
    const fetchMock = vi.mocked(fetch)
    let serverUp = false
    const uploads = () => fetchMock.mock.calls.filter(([url]) => url === '/api/judge/games').length
    fetchMock.mockImplementation(async (url, init) => {
      if (url === '/api/judge/games') return { ok: serverUp, json: async () => ({}) } as Response
      const { text } = JSON.parse(String(init?.body)) as { text: string }
      return { ok: true, json: async () => ({ syllables: SYLLABLES[text] ?? [text] }) } as Response
    })

    await startWith('ออย\nบีม')
    await submit('กาแฟ')
    await waitFor(() => expect(uploads()).toBe(1), { timeout: 3000 })
    cleanup()

    serverUp = true
    await renderApp()
    await waitFor(() => expect(uploads()).toBe(2), { timeout: 3000 })
    cleanup()

    await renderApp()
    await new Promise((resolve) => setTimeout(resolve, 2000))
    expect(uploads()).toBe(2)
  }, 10000)

  describe('account backup', () => {
    it('offers Google sign-in but plays without it', async () => {
      await startWith('ออย\nบีม')
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))
      expect(screen.getByRole('button', { name: 'เข้าสู่ระบบด้วย Google' })).toBeInTheDocument()
    })

    it('brings in games from the account and backs up this device\'s games', async () => {
      cloud.account = { id: 'u1', email: 'judge@example.com' }
      cloud.remote = [
        {
          id: 'fromcloud1',
          updatedAt: 5,
          deleted: false,
          game: {
            id: 'fromcloud1',
            createdAt: 1,
            updatedAt: 5,
            round: {
              players: [
                { id: 'p1', name: 'เจ' },
                { id: 'p2', name: 'บีม' },
              ],
              events: [{ type: 'word', playerId: 'p1', word: 'กาแฟ', syllables: ['กา', 'แฟ'] }],
            },
          },
        },
      ]
      await startWith('ออย\nบีม')
      await submit('มหา')
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))

      expect(screen.getByText(/เข้าสู่ระบบเป็น judge@example.com/)).toBeInTheDocument()
      // the account's game (เจ, บีม) is listed next to the one played here (ออย, บีม)
      expect(await screen.findByText(/เจ, บีม/, { selector: 'div.note' }, { timeout: 4000 })).toBeInTheDocument()
      expect(screen.getByText(/ออย, บีม/, { selector: 'div.note' })).toBeInTheDocument()
      await waitFor(() => expect(cloud.pushed.flat().length).toBeGreaterThan(0), { timeout: 4000 })
      const pushedIds = cloud.pushed.flat().map((g) => g.id)
      expect(pushedIds).not.toContain('fromcloud1')
      expect(pushedIds.length).toBeGreaterThan(0)
    }, 10000)

    it('shows a retry button only when a backup fails', async () => {
      const { pullGames } = await import('./cloud')
      cloud.account = { id: 'u1', email: null }
      vi.mocked(pullGames).mockRejectedValueOnce(new Error('offline'))
      await startWith('ออย\nบีม')
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))

      // the backup on signing in failed: a retry button shows until a backup succeeds
      fireEvent.click(await screen.findByRole('button', { name: 'ลองอีกครั้ง' }, { timeout: 4000 }))
      await waitFor(() => expect(screen.getByText(/สำรองล่าสุด/)).toBeInTheDocument(), { timeout: 4000 })
      expect(screen.queryByRole('button', { name: 'ลองอีกครั้ง' })).not.toBeInTheDocument()
    }, 10000)

    it('asks before adding games played signed out, and keeps them apart if not', async () => {
      await startWith('ออย\nบีม')
      await submit('กาแฟ')
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))

      act(() => cloud.become({ id: 'u1', email: 'a@example.com' }))
      const ask = await screen.findByRole('dialog', { name: 'เพิ่มเกมเข้าบัญชี' })
      expect(within(ask).getByText(/1 เกม/)).toBeInTheDocument()
      fireEvent.click(within(ask).getByRole('button', { name: 'ไม่ต้อง' }))

      // not this account's game: not listed, not backed up
      expect(screen.queryByText(/กำลังเล่น · ตาของ บีม$/)).not.toBeInTheDocument()
      await waitFor(() => expect(screen.getByText(/สำรองล่าสุด/)).toBeInTheDocument(), { timeout: 4000 })
      expect(cloud.pushed.flat()).toEqual([])

      // signed out again, the game is back
      act(() => cloud.become(null))
      expect(await screen.findByText(/กำลังเล่น · ตาของ บีม$/)).toBeInTheDocument()
    }, 10000)

    it('adds games played signed out to the account when asked to', async () => {
      await startWith('ออย\nบีม')
      await submit('กาแฟ')
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))

      act(() => cloud.become({ id: 'u1', email: 'a@example.com' }))
      fireEvent.click(await screen.findByRole('button', { name: 'เพิ่มเข้าบัญชี' }))

      expect(screen.getByText(/กำลังเล่น · ตาของ บีม$/)).toBeInTheDocument()
      await waitFor(() => expect(cloud.pushed.flat()).toHaveLength(1), { timeout: 4000 })
      expect(cloud.pushed.flat()[0].game?.owner).toBe('u1')
    }, 10000)

    it('never shows or backs up one account\'s games under another', async () => {
      cloud.account = { id: 'u1', email: 'a@example.com' }
      await startWith('ออย\nบีม')
      await submit('กาแฟ')
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))
      await waitFor(() => expect(cloud.pushed.flat()).toHaveLength(1), { timeout: 4000 })

      // sign out (the game is backed up, then removed from this device)
      cloud.remote = cloud.pushed.flat()
      fireEvent.click(screen.getByRole('button', { name: 'ออกจากระบบ' }))
      fireEvent.click(screen.getByRole('button', { name: 'ยืนยันออกจากระบบ' }))
      await waitFor(() => expect(screen.getByRole('button', { name: 'เข้าสู่ระบบด้วย Google' })).toBeInTheDocument())
      expect(screen.queryByText(/กำลังเล่น · ตาของ บีม$/)).not.toBeInTheDocument()

      cloud.pushed = []
      const backupOfU1 = cloud.remote
      cloud.remote = []
      act(() => cloud.become({ id: 'u2', email: 'b@example.com' }))
      await waitFor(() => expect(screen.getByText(/สำรองล่าสุด/)).toBeInTheDocument(), { timeout: 4000 })
      expect(screen.queryByText(/กำลังเล่น · ตาของ บีม$/)).not.toBeInTheDocument()
      expect(cloud.pushed.flat()).toEqual([])

      // nor its player names
      expect(screen.getByLabelText('ผู้เล่น')).toHaveValue('')

      // the first account gets its game back from its backup, and its names
      cloud.remote = backupOfU1
      act(() => cloud.become({ id: 'u1', email: 'a@example.com' }))
      expect(await screen.findByText(/กำลังเล่น · ตาของ บีม$/, {}, { timeout: 4000 })).toBeInTheDocument()
      expect(screen.getByLabelText('ผู้เล่น')).toHaveValue('ออย\nบีม')
    }, 12000)

    it('removes the account\'s games from this device on sign out, after backing up', async () => {
      cloud.account = { id: 'u1', email: 'a@example.com' }
      await startWith('ออย\nบีม')
      await submit('กาแฟ')
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))

      fireEvent.click(screen.getByRole('button', { name: 'ออกจากระบบ' }))
      fireEvent.click(screen.getByRole('button', { name: 'ยืนยันออกจากระบบ' }))

      await waitFor(() => expect(screen.getByRole('button', { name: 'เข้าสู่ระบบด้วย Google' })).toBeInTheDocument())
      expect(cloud.pushed.flat().map((g) => g.game?.round.players[0].name)).toContain('ออย')
      // gone from this device: signing in as someone else or again shows nothing locally
      act(() => cloud.become({ id: 'u1', email: 'a@example.com' }))
      await waitFor(() => expect(screen.getByText(/สำรองล่าสุด/)).toBeInTheDocument(), { timeout: 4000 })
      expect(screen.queryByText(/กำลังเล่น · ตาของ บีม$/)).not.toBeInTheDocument()
    }, 12000)

    it('when the backup before sign out fails, waits or gives up the games not backed up', async () => {
      const { pullGames } = await import('./cloud')
      cloud.account = { id: 'u1', email: 'a@example.com' }
      await startWith('ออย\nบีม')
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))
      await waitFor(() => expect(cloud.pushed.flat()).toHaveLength(1), { timeout: 4000 })
      cloud.remote = cloud.pushed.flat()

      // a second game, then the network goes away before it is backed up
      vi.mocked(pullGames).mockRejectedValue(new Error('offline'))
      onTestFinished(() => {
        vi.mocked(pullGames).mockReset()
        vi.mocked(pullGames).mockImplementation(async () => cloud.remote)
      })
      fireEvent.change(screen.getByLabelText('ผู้เล่น'), { target: { value: 'เจ\nบีม' } })
      fireEvent.click(screen.getByRole('button', { name: 'เริ่มเกม' }))
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))

      fireEvent.click(screen.getByRole('button', { name: 'ออกจากระบบ' }))
      fireEvent.click(screen.getByRole('button', { name: 'ยืนยันออกจากระบบ' }))
      expect(await screen.findByText(/มี 1 เกมที่ยังไม่ได้สำรอง/)).toBeInTheDocument()
      expect(screen.getByText(/เข้าสู่ระบบเป็น a@example.com/)).toBeInTheDocument()

      // waiting: retry still fails, still signed in
      fireEvent.click(screen.getByRole('button', { name: 'ลองอีกครั้ง' }))
      await waitFor(() => expect(screen.getByRole('button', { name: 'ลองอีกครั้ง' })).not.toBeDisabled())
      expect(screen.getByText(/เข้าสู่ระบบเป็น a@example.com/)).toBeInTheDocument()

      // giving up: signed out, nothing of the account left on the device
      vi.mocked(pullGames).mockReset()
      vi.mocked(pullGames).mockImplementation(async () => cloud.remote)
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
      fireEvent.click(screen.getByRole('button', { name: 'ออกและทิ้งเกมที่ยังไม่ได้สำรอง' }))
      expect(confirm.mock.lastCall?.[0]).toMatch(/1 เกมที่ยังไม่ได้สำรองจะหายถาวร/)
      await waitFor(() => expect(screen.getByRole('button', { name: 'เข้าสู่ระบบด้วย Google' })).toBeInTheDocument())
      expect(screen.queryByText(/ออย, บีม|เจ, บีม/, { selector: 'div.note' })).not.toBeInTheDocument()

      // signing in again brings back only the game that was backed up
      act(() => cloud.become({ id: 'u1', email: 'a@example.com' }))
      expect(await screen.findByText(/ออย, บีม/, { selector: 'div.note' })).toBeInTheDocument()
      expect(screen.queryByText(/เจ, บีม/, { selector: 'div.note' })).not.toBeInTheDocument()
    }, 15000)

    it('brings back a game deleted from the account when it is imported again', async () => {
      cloud.account = { id: 'u1', email: null }
      cloud.remote = [{ id: 'imported1', updatedAt: Date.now() - 1000, deleted: true, game: null }]
      await renderApp()
      const file = new File(
        [
          JSON.stringify({
            app: 'khamtongchueam-judge',
            version: 1,
            exportedAt: 1,
            games: [
              {
                id: 'imported1',
                createdAt: 1,
                updatedAt: 2,
                round: {
                  players: [
                    { id: 'p1', name: 'ออย' },
                    { id: 'p2', name: 'บีม' },
                  ],
                  events: [{ type: 'word', playerId: 'p1', word: 'กาแฟ', syllables: ['กา', 'แฟ'] }],
                },
              },
            ],
          }),
        ],
        'games.json',
        { type: 'application/json' },
      )
      fireEvent.change(screen.getByLabelText('ไฟล์เกมที่จะนำเข้า'), { target: { files: [file] } })
      expect(await screen.findByText('นำเข้า 1 เกมใหม่')).toBeInTheDocument()

      await waitFor(() => expect(cloud.pushed.flat().some((g) => g.id === 'imported1' && !g.deleted)).toBe(true), {
        timeout: 4000,
      })
      expect(screen.getByText(/กำลังเล่น · ตาของ บีม$/)).toBeInTheDocument()
    }, 10000)

    it('sends a deletion to the account', async () => {
      cloud.account = { id: 'u1', email: null }
      await startWith('ออย\nบีม')
      fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      fireEvent.click(screen.getByRole('button', { name: 'ลบเกม ออย, บีม' }))
      await waitFor(
        () => expect(cloud.pushed.flat().some((g) => g.deleted)).toBe(true),
        { timeout: 4000 },
      )
    }, 10000)
  })

  it('competition mode opens each round with the judge\'s word', async () => {
    await renderApp()
    fireEvent.change(screen.getByLabelText('ผู้เล่น'), { target: { value: 'ออย\nบีม' } })
    fireEvent.click(screen.getByRole('button', { name: 'แข่ง' }))
    fireEvent.click(screen.getByRole('button', { name: 'เริ่มเกม' }))

    expect(screen.getByText('คำเปิด', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.queryByRole('timer')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'ไม่ทันเวลา' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('คำเปิดของกรรมการ'), { target: { value: 'ทะเล' } })
    fireEvent.click(screen.getByRole('button', { name: 'ส่ง' }))

    expect(await screen.findByText('ออย', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText(/กรรมการ \(คำเปิด\)/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'ตัวเลือก ทะเล' }))
    expect(screen.queryByRole('button', { name: 'ตัดสิน ทะเล' })).not.toBeInTheDocument()
    expect(screen.getByText(/โหมดแข่ง/)).toBeInTheDocument()

    await submit('หาดทราย')
    fireEvent.click(screen.getByRole('button', { name: 'ตัวเลือก หาดทราย' }))
    expect(screen.getByRole('button', { name: 'ชาเลนจ์ หาดทราย' })).toBeInTheDocument()
  })

  it('plays a match: points per round, next round reversed, a tie on equal totals', async () => {
    await startWith('ออย\nบีม\nเจ')
    const tooSlow = () => fireEvent.click(screen.getByRole('button', { name: 'ไม่ทันเวลา' }))

    // round 1: ออย then บีม too slow → เจ wins
    tooSlow()
    tooSlow()
    expect(screen.getByRole('heading', { name: 'เจ ชนะ' })).toBeInTheDocument()
    expect(screen.getByText('รอบ 1/4 จบแล้ว')).toBeInTheDocument()
    const table = () => screen.getByRole('table')
    expect(within(table()).getByRole('row', { name: /เจ 3/ })).toBeInTheDocument()
    expect(within(table()).getByRole('row', { name: /บีม 1/ })).toBeInTheDocument()

    // round 2: เจ starts and play goes the other way: เจ, บีม, ออย
    fireEvent.click(screen.getByRole('button', { name: /^รอบถัดไป \(2\/4\)/ }))
    expect(screen.getByText('เจ', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText(/ถัดไป บีม/)).toBeInTheDocument()
    expect(screen.getByText(/รอบ 2\/4/)).toBeInTheDocument()
    tooSlow() // เจ out
    tooSlow() // บีม out → ออย wins
    fireEvent.click(screen.getByRole('button', { name: /^รอบถัดไป \(3\/4\)/ }))
    tooSlow()
    tooSlow()
    fireEvent.click(screen.getByRole('button', { name: /^รอบถัดไป \(4\/4\)/ }))
    tooSlow()
    tooSlow()

    expect(screen.getByRole('heading', { name: /^จบแมตช์/ })).toBeInTheDocument()
    // a new match starts over in round 1's order: ออย, บีม, เจ
    fireEvent.click(screen.getByRole('button', { name: 'เริ่มแมตช์ใหม่' }))
    expect(screen.getByText('ออย', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText(/ถัดไป บีม/)).toBeInTheDocument()
    expect(screen.getByText(/รอบ 1\/4/)).toBeInTheDocument()
  })

  it('suggests earlier names and line-ups under the players box', async () => {
    await startWith('ออย\nบีม')
    fireEvent.click(screen.getByRole('button', { name: 'หน้าแรก' }))
    const box = screen.getByLabelText('ผู้เล่น') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'เพิ่ม บีม' }))
    expect(box.value).toBe('บีม')
    // a name already in the box is not offered again
    expect(screen.queryByRole('button', { name: 'เพิ่ม บีม' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'เพิ่ม ออย' }))
    expect(box.value).toBe('บีม\nออย')
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'ใช้กลุ่ม ออย, บีม' }))
    expect(box.value).toBe('ออย\nบีม')
  })

  it('shows hints under the typed word and keeps them with the word', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const { text, previous } = JSON.parse(String(init?.body)) as { text: string; previous?: string }
        const hints =
          text === 'หมา' && previous === 'ด็อก'
            ? [{ kind: 'translation', of: 'ด็อก', english: 'dog' }]
            : text === 'กิน'
              ? [{ kind: 'not-noun', of: null, english: null }]
              : []
        return { ok: true, json: async () => ({ syllables: [text], hints }) }
      }),
    )
    await startWith('ออย\nบีม\nเจ')
    const box = screen.getByLabelText(/^คำของ/)
    fireEvent.change(box, { target: { value: 'กิน' } })
    expect(await screen.findByText(/อาจไม่ใช่คำนาม/)).toBeInTheDocument()
    fireEvent.change(box, { target: { value: 'ด็อก' } })
    await waitFor(() => expect(screen.queryByText(/อาจไม่ใช่คำนาม/)).not.toBeInTheDocument())
    await submit('ด็อก')

    // the word before is sent along, so a translation of it is pointed out
    fireEvent.change(screen.getByLabelText(/^คำของ/), { target: { value: 'หมา' } })
    expect(await screen.findByText('⚠ อาจเป็นคำแปลของ “ด็อก” (dog)')).toBeInTheDocument()
    // a hint never stops the word: the judge decides
    await submit('หมา')
    expect(screen.getByText('หมา', { selector: '.word' })).toBeInTheDocument()
    expect(screen.getByText('⚠ อาจเป็นคำแปล', { selector: '.tag' })).toBeInTheDocument()

    // sent at once: the hint shows under the turn, with a button to rule it out
    const banner = screen.getByRole('region', { name: 'คำเตือนที่ยังไม่ได้ดู' })
    expect(within(banner).getByText('⚠ “หมา” แปลจาก “ด็อก”? (dog)')).toBeInTheDocument()
    fireEvent.click(within(banner).getByRole('button', { name: 'คำต้องห้าม' }))
    expect(screen.getByRole('heading', { name: 'บีม ตกรอบ' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'คำเตือนที่ยังไม่ได้ดู' })).not.toBeInTheDocument()
  })

  it('keeps hints when the word is sent before they show, until the judge deals with them', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const { text } = JSON.parse(String(init?.body)) as { text: string }
        const hints = text === 'กิน' || text === 'สวย' ? [{ kind: 'not-noun', by: 'dictionary' }] : []
        return { ok: true, json: async () => ({ syllables: [text], hints }) }
      }),
    )
    await startWith('ออย\nบีม\nเจ')
    await submit('กิน') // sent straight away, before any preview
    const banner = () => screen.getByRole('region', { name: 'คำเตือนที่ยังไม่ได้ดู' })
    expect(within(banner()).getByText('⚠ “กิน” ไม่ใช่นาม?')).toBeInTheDocument()
    await submit('บ้าน')
    await submit('สวย')
    // both stay, newest first, until the judge deals with them
    const rows = within(banner()).getAllByText(/^⚠/)
    expect(rows.map((row) => row.textContent)).toEqual(['⚠ “สวย” ไม่ใช่นาม? · พจนานุกรม'])
    // one row shows; the rest open on a tap
    fireEvent.click(within(banner()).getByRole('button', { name: 'อีก 1 คำเตือน ▾' }))
    expect(within(banner()).getAllByText(/^⚠/).map((row) => row.textContent)).toEqual(['⚠ “สวย” ไม่ใช่นาม? · พจนานุกรม', '⚠ “กิน” ไม่ใช่นาม? · พจนานุกรม'])
    // let กิน stand: it leaves the list, its tag stays in the word list
    fireEvent.click(within(banner()).getAllByRole('button', { name: 'ผ่าน' })[1])
    expect(within(banner()).queryByText(/“กิน”/)).not.toBeInTheDocument()
    expect(screen.getAllByText('⚠ อาจไม่ใช่คำนาม', { selector: '.tag' })).toHaveLength(2)
    fireEvent.click(within(banner()).getByRole('button', { name: 'ผ่าน' }))
    expect(screen.queryByRole('region', { name: 'คำเตือนที่ยังไม่ได้ดู' })).not.toBeInTheDocument()
  })

  it('puts the AI hints on a word when they arrive, without holding the judge up', async () => {
    let answer: (value: unknown) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const { text, check } = JSON.parse(String(init?.body)) as { text: string; check?: boolean }
        if (check && text === 'ขวา') {
          await new Promise((resolve) => (answer = resolve))
          return {
            ok: true,
            json: async () => ({
              syllables: [text],
              hints: [{ kind: 'not-noun', by: 'model' }],
              checked: { by: 'model', model: 'gemma' },
            }),
          }
        }
        return { ok: true, json: async () => ({ syllables: [text], hints: [] }) }
      }),
    )
    await startWith('ออย\nบีม\nเจ')
    await submit('ซ้าย')
    await submit('ขวา') // logged at once, before the AI answers
    expect(screen.getByText('ขวา', { selector: '.word' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'คำเตือนที่ยังไม่ได้ดู' })).not.toBeInTheDocument()
    await submit('หน้า') // the next player goes on
    answer(null)
    const banner = await screen.findByRole('region', { name: 'คำเตือนที่ยังไม่ได้ดู' })
    expect(within(banner).getByText(/^⚠/).textContent).toBe('⚠ “ขวา” ไม่ใช่นาม? · AI')
    // ruling an earlier word out removes the words after it: shown first, as in the word list
    fireEvent.click(within(banner).getByRole('button', { name: 'ไม่ใช่คำนาม' }))
    const confirm = within(banner).getByRole('group', { name: 'ยืนยัน “ขวา” ไม่ใช่คำนาม' })
    expect(within(confirm).getByText(/ลบ 1 คำหลังจากนั้น: หน้า/)).toBeInTheDocument()
    expect(screen.getByText('หน้า', { selector: '.word' })).toBeInTheDocument()
    fireEvent.click(within(confirm).getByRole('button', { name: 'ยกเลิก' }))
    fireEvent.click(within(banner).getByRole('button', { name: 'ไม่ใช่คำนาม' }))
    fireEvent.click(within(banner).getByRole('button', { name: 'ยืนยัน' }))
    expect(screen.getByRole('heading', { name: 'บีม ตกรอบ' })).toBeInTheDocument()
    expect(screen.queryByText('หน้า', { selector: '.word' })).not.toBeInTheDocument()
  })

  it('drops a late AI answer for a word taken back', async () => {
    let answer: (value: unknown) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const { text, check } = JSON.parse(String(init?.body)) as { text: string; check?: boolean }
        if (check) {
          await new Promise((resolve) => (answer = resolve))
          return { ok: true, json: async () => ({ syllables: [text], hints: [{ kind: 'not-noun', by: 'model' }], checked: { by: 'model' } }) }
        }
        return { ok: true, json: async () => ({ syllables: [text], hints: [] }) }
      }),
    )
    await startWith('ออย\nบีม')
    await submit('กิน')
    fireEvent.click(screen.getByRole('button', { name: /^ย้อนกลับ/ }))
    answer(null)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByRole('region', { name: 'คำเตือนที่ยังไม่ได้ดู' })).not.toBeInTheDocument()
  })

  it('says when the AI could not check the word', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const { text, check } = JSON.parse(String(init?.body)) as { text: string; check?: boolean }
        const checked = check ? { by: 'dictionary', reason: 'quota', until: new Date(2026, 10, 26, 15, 0).getTime() } : null
        return { ok: true, json: async () => ({ syllables: [text], hints: [], checked }) }
      }),
    )
    await startWith('ออย\nบีม')
    await submit('บ้าน')
    expect(await screen.findByText('เช็กด้วยพจนานุกรมอย่างเดียว · โควตา AI หมด (กลับมา 15:00)')).toBeInTheDocument()
  })

  describe('sounds', () => {
    const buzz = vi.fn()
    beforeEach(() => {
      buzz.mockClear()
      Object.defineProperty(navigator, 'vibrate', { configurable: true, value: buzz })
    })
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'vibrate')
    })

    it('switches each sound on or off on its own and remembers it', async () => {
      await startWith('ออย\nบีม')
      expect(screen.queryByRole('group', { name: 'เสียง' })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /^(🔔 เสียง|🔕 ปิดเสียง)$/ }))
      const timeUp = () => screen.getByRole('switch', { name: /เสียงหมดเวลา/ })
      const out = () => screen.getByRole('switch', { name: /เสียงตกรอบอัตโนมัติ/ })
      expect(timeUp()).toBeChecked()
      expect(out()).toBeChecked()
      fireEvent.click(timeUp())
      expect(timeUp()).not.toBeChecked()
      expect(out()).toBeChecked()
      const { soundEnabled } = await import('./sound')
      expect(soundEnabled('timeUp')).toBe(false)
      expect(soundEnabled('elimination')).toBe(true)
      // the button only says "off" when every sound is off
      expect(screen.getByRole('button', { name: /^(🔔 เสียง|🔕 ปิดเสียง)$/ })).toHaveTextContent('🔔 เสียง')
      fireEvent.click(out())
      expect(screen.getByRole('button', { name: /^(🔔 เสียง|🔕 ปิดเสียง)$/ })).toHaveTextContent('ปิดเสียง')
    })

    it('lets the judge try each sound, even when its switch is off', async () => {
      await startWith('ออย\nบีม')
      fireEvent.click(screen.getByRole('button', { name: /^(🔔 เสียง|🔕 ปิดเสียง)$/ }))
      fireEvent.click(screen.getByRole('switch', { name: /เสียงหมดเวลา/ }))
      fireEvent.click(screen.getByRole('switch', { name: /เสียงตกรอบอัตโนมัติ/ }))
      expect(screen.getByRole('button', { name: /^(🔔 เสียง|🔕 ปิดเสียง)$/ })).toHaveTextContent('ปิดเสียง')
      fireEvent.click(screen.getByRole('button', { name: 'ลองฟัง เสียงหมดเวลา' }))
      expect(buzz).toHaveBeenLastCalledWith(300)
      fireEvent.click(screen.getByRole('button', { name: 'ลองฟัง เสียงตกรอบอัตโนมัติ (พยางค์ซ้ำ)' }))
      expect(buzz).toHaveBeenLastCalledWith([120, 80, 120])
      // trying a sound does not switch it on
      expect(screen.getByRole('switch', { name: /เสียงหมดเวลา/ })).not.toBeChecked()
    })

    it('keeps the old single switch: off there means every sound stays off', async () => {
      localStorage.setItem('khamtongchueam-judge-sound', 'off')
      const { soundEnabled } = await import('./sound')
      expect(soundEnabled('timeUp')).toBe(false)
      expect(soundEnabled('elimination')).toBe(false)
      // a choice made since wins over the old one
      localStorage.setItem('khamtongchueam-judge-sound-elimination', 'on')
      expect(soundEnabled('elimination')).toBe(true)
      expect(soundEnabled('timeUp')).toBe(false)
    })

    it('sounds when a repeated syllable puts the speaker out on sending, and only then', async () => {
      await startWith('ออย\nบีม\nเจ')
      await submit('หาดทราย')
      expect(buzz).not.toHaveBeenCalled() // an ordinary word
      await submit('ทรายทอง') // repeats ทราย: บีม is out
      expect(buzz).toHaveBeenCalledWith([120, 80, 120])
      expect(screen.getByRole('heading', { name: 'บีม ตกรอบ' })).toBeInTheDocument()

      // taking the word back is the judge's own action: no sound
      buzz.mockClear()
      fireEvent.click(screen.getByRole('button', { name: /^ย้อนกลับ/ }))
      expect(buzz).not.toHaveBeenCalled()
    })

    it('stays quiet when that sound is off', async () => {
      await startWith('ออย\nบีม\nเจ')
      fireEvent.click(screen.getByRole('button', { name: /^(🔔 เสียง|🔕 ปิดเสียง)$/ }))
      fireEvent.click(screen.getByRole('switch', { name: /เสียงตกรอบอัตโนมัติ/ }))
      await submit('หาดทราย')
      await submit('ทรายทอง')
      expect(screen.getByRole('heading', { name: 'บีม ตกรอบ' })).toBeInTheDocument()
      expect(buzz).not.toHaveBeenCalled()
    })
  })

  it('corrects the spelling of an earlier word', async () => {
    await startWith('ออย\nบีม\nเจ')
    await submit('กาแป')
    await submit('หาดทราย')

    pick('แก้คำ', 'กาแป')
    fireEvent.change(screen.getByLabelText('คำ (แก้ถ้าพิมพ์ผิด)'), { target: { value: 'กาแฟ' } })
    // the segmenter splits the corrected word
    await waitFor(() => expect(screen.getByLabelText(/แก้การแยก “กาแฟ”/)).toHaveValue('กา แฟ'))
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }))

    expect(screen.getByText('กาแฟ', { selector: '.word' })).toBeInTheDocument()
    expect(screen.queryByText('กาแป')).not.toBeInTheDocument()
    expect(screen.queryByText('แยกเอง')).not.toBeInTheDocument()
  })

  it('opens an earlier round from the score table', async () => {
    await startWith('ออย\nบีม')
    await submit('กาแฟ')
    fireEvent.click(screen.getByRole('button', { name: 'ไม่ทันเวลา' }))
    fireEvent.click(screen.getByRole('button', { name: /^รอบถัดไป \(2\/4\)/ }))

    fireEvent.click(screen.getByRole('button', { name: 'คะแนน' }))
    fireEvent.click(screen.getByRole('button', { name: 'ดูรอบ 1' }))
    expect(screen.getByText('รอบ 1/4 จบแล้ว')).toBeInTheDocument()
    expect(screen.getByText('กาแฟ', { selector: '.word' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'ไปรอบ 2' }))
    expect(screen.getByText(/รอบ 2\/4/)).toBeInTheDocument()
  })

  it('says what undo takes back, and puts it back with redo', async () => {
    await startWith('ออย\nบีม\nเจ')
    await submit('กาแฟ')
    await submit('หาดทราย')

    fireEvent.click(screen.getByRole('button', { name: 'ย้อนกลับ: หาดทราย' }))
    fireEvent.click(screen.getByRole('button', { name: 'ย้อนกลับ: กาแฟ' }))
    expect(screen.getByText('ยังไม่มีคำในรอบนี้')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'ทำซ้ำ: กาแฟ' }))
    fireEvent.click(screen.getByRole('button', { name: 'ทำซ้ำ: หาดทราย' }))
    expect(screen.getByText('หาดทราย', { selector: '.word' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^ทำซ้ำ/ })).not.toBeInTheDocument()
  })

  it('drops what could be redone once something new is entered', async () => {
    await startWith('ออย\nบีม\nเจ')
    await submit('กาแฟ')
    fireEvent.click(screen.getByRole('button', { name: 'ย้อนกลับ: กาแฟ' }))
    await submit('หาดทราย')
    expect(screen.queryByRole('button', { name: /^ทำซ้ำ/ })).not.toBeInTheDocument()
  })
})

async function cleanupAndRender() {
  cleanup()
  await renderApp()
}
