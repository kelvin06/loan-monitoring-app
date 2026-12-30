// The settings form: what is read from typed text, what is shown and what is sent.
import { describe, expect, it } from 'vitest'
import type { LenderSettings } from '../../src/shared/api'
import type { ApiFailure } from '../../src/web/api'
import {
  checkSettings,
  feeErrorsAfter,
  feeRow,
  formFrom,
  readHundredths,
  settingsFailure,
  typed,
  type SettingsForm,
} from '../../src/web/settingsForm'

const saved: LenderSettings = {
  method: 'diminishing',
  rateBp: 350,
  penaltyBp: 0,
  graceDays: 3,
  fees: [
    { name: 'Processing fee', kind: 'percent', percentBp: 250 },
    { name: 'Document fee', kind: 'fixed', amountCentavos: 150_005 },
  ],
}

const filled = (change: Partial<SettingsForm> = {}): SettingsForm => ({
  method: 'flat',
  rate: '2',
  penalty: '5',
  grace: '3',
  fees: [],
  ...change,
})

describe('readHundredths', () => {
  it.each([
    ['0', 0],
    ['2', 200],
    ['2.5', 250],
    ['2.05', 205],
    [' 19.99 ', 1999],
    ['0.29', 29],
    ['007', 700],
  ])('reads %s', (text, hundredths) => {
    expect(readHundredths(text)).toBe(hundredths)
  })

  it.each(['', ' ', '.5', '5.', '2.505', '-1', '+1', '1e3', '0x10', '1 000', '1,000', '₱5', '5%', '١'])(
    'refuses "%s"',
    (text) => {
      expect(readHundredths(text)).toBeNull()
    },
  )

  it('takes correctly grouped commas in amounts only', () => {
    expect(readHundredths('999,999.99', true)).toBe(99_999_999)
    expect(readHundredths('1,000', true)).toBe(100_000)
    expect(readHundredths('1000', true)).toBe(100_000)
    for (const wrong of ['1,00', '10,00.50', ',100', '1,000,', '1000,000', '1.000,00']) {
      expect(readHundredths(wrong, true)).toBeNull()
    }
  })
})

describe('formFrom', () => {
  it('is empty before the first save, with no method chosen', () => {
    expect(formFrom(null)).toEqual({ method: '', rate: '', penalty: '', grace: '', fees: [] })
  })

  it('shows what is stored as it would be typed', () => {
    const form = formFrom(saved)
    expect(form).toMatchObject({ method: 'diminishing', rate: '3.50', penalty: '0.00', grace: '3' })
    expect(form.fees.map(({ name, kind, value }) => [name, kind, value])).toEqual([
      ['Processing fee', 'percent', '2.50'],
      ['Document fee', 'fixed', '1,500.05'],
    ])
  })

  it('sends back what it was given', () => {
    expect(checkSettings(formFrom(saved)).request).toEqual(saved)
  })

  it('keeps the keys of the rows on screen', () => {
    const first = formFrom(saved)
    expect(formFrom(saved, first.fees).fees.map((fee) => fee.key)).toEqual(first.fees.map((fee) => fee.key))
  })
})

describe('typed', () => {
  it('ignores row keys and sees any change of text', () => {
    expect(typed(formFrom(saved))).toBe(typed(formFrom(saved)))
    const changed = formFrom(saved)
    changed.fees[0].name = 'Processing fee '
    expect(typed(changed)).not.toBe(typed(formFrom(saved)))
    expect(typed(filled({ fees: [feeRow()] }))).not.toBe(typed(filled()))
  })
})

describe('checkSettings', () => {
  it('asks for everything on an empty form, fees apart', () => {
    const { errors, request } = checkSettings(formFrom(null))
    expect(request).toBeNull()
    expect(errors).toMatchObject({
      method: 'Choose an interest method.',
      rate: 'Enter the monthly rate.',
      penalty: 'Enter the penalty, or 0 for none.',
      grace: 'Enter the grace days, or 0 for none.',
      fees: {},
    })
  })

  it('takes the limits and refuses what is past them', () => {
    expect(checkSettings(filled({ rate: '20', penalty: '25', grace: '30' })).request).toMatchObject({
      rateBp: 2000,
      penaltyBp: 2500,
      graceDays: 30,
    })
    expect(checkSettings(filled({ rate: '0', penalty: '0', grace: '0' })).request).not.toBeNull()

    const { errors, request } = checkSettings(filled({ rate: '20.01', penalty: '25.01', grace: '31' }))
    expect(request).toBeNull()
    expect(errors.rate).toContain('20.00%')
    expect(errors.penalty).toContain('25.00%')
    expect(errors.grace).toContain('0 to 30')
  })

  it('refuses a third decimal and a part of a day instead of rounding', () => {
    const { errors } = checkSettings(filled({ rate: '2.505', grace: '1.5' }))
    expect(errors.rate).toContain('two decimals')
    expect(errors.grace).toContain('whole number')
  })

  it('checks each fee against its kind', () => {
    const fees = [
      feeRow('A', 'fixed', '999,999.99'),
      feeRow('B', 'percent', '100'),
      feeRow('C', 'fixed', '1,000,000'),
      feeRow('D', 'percent', '100.01'),
      feeRow('E', 'fixed', '0'),
      feeRow('F', 'percent', '1,000'),
      feeRow('G', 'fixed', ''),
    ]
    const { errors, request } = checkSettings(filled({ fees }))
    expect(request).toBeNull()
    expect(fees.map((fee) => !!errors.fees[fee.key]?.value)).toEqual([false, false, true, true, true, true, true])
  })

  it('checks fee names: present, short enough, visible and unique ignoring case', () => {
    const fees = ['Fee', ' fee ', '  ', 'x'.repeat(61), 'a\tb', '\u{1F511}'.repeat(60)].map((name) =>
      feeRow(name, 'fixed', '1'),
    )
    const { errors } = checkSettings(filled({ fees }))
    expect(fees.map((fee) => errors.fees[fee.key]?.name)).toEqual([
      undefined,
      'Another fee already has this name.',
      'Enter a name for this fee.',
      'Use a name of 60 characters or fewer.',
      'Remove the tab or other hidden characters from the name.',
      undefined,
    ])
  })

  it('refuses more than ten fees', () => {
    const fees = Array.from({ length: 11 }, (_, n) => feeRow(`Fee ${n}`, 'fixed', '1'))
    expect(checkSettings(filled({ fees })).errors.list).toContain('at most 10')
    expect(checkSettings(filled({ fees: fees.slice(1) })).request?.fees).toHaveLength(10)
  })

  it('sends trimmed names and only the value of each kind', () => {
    const fees = [feeRow(' Stamp ', 'fixed', ' 0.01 '), feeRow('Service', 'percent', '0.01')]
    expect(checkSettings(filled({ fees })).request?.fees).toStrictEqual([
      { name: 'Stamp', kind: 'fixed', amountCentavos: 1 },
      { name: 'Service', kind: 'percent', percentBp: 1 },
    ])
  })
})

describe('feeErrorsAfter', () => {
  const rows = [feeRow(), feeRow(), feeRow('A', 'fixed', '1'), feeRow('a', 'fixed', '1')]
  const errors = {
    [rows[0]!.key]: { name: 'Enter a name for this fee.', value: 'Enter the fee amount.' },
    [rows[1]!.key]: { name: 'Enter a name for this fee.', value: 'Enter the fee amount.' },
    [rows[3]!.key]: { name: 'Another fee already has this name.' },
  }

  it('keeps every error when a row is added', () => {
    expect(feeErrorsAfter(errors, rows, [...rows, feeRow()])).toEqual(errors)
  })

  it('drops only the errors of a removed row', () => {
    const left = feeErrorsAfter(errors, rows, rows.slice(1))
    expect(left).toEqual({ [rows[1]!.key]: errors[rows[1]!.key], [rows[3]!.key]: errors[rows[3]!.key] })
  })

  it('drops a duplicate name once the other row is removed', () => {
    const left = feeErrorsAfter(errors, rows, [rows[0]!, rows[1]!, rows[3]!])
    expect(left).toEqual({ [rows[0]!.key]: errors[rows[0]!.key], [rows[1]!.key]: errors[rows[1]!.key] })
  })
})

describe('settingsFailure', () => {
  const rows = [feeRow('A'), feeRow('B')]
  const refused = (code: ApiFailure['code'], message = 'No.') => settingsFailure({ ok: false, code, message }, rows)

  it('puts a refusal on its field', () => {
    expect(refused('invalid_rate').errors.rate).toBeDefined()
    expect(refused('invalid_method').errors.method).toBeDefined()
    expect(refused('too_many_fees').errors.list).toBeDefined()
    expect(refused('invalid_rate').message).toBe('')
  })

  it('puts a fee refusal on its row', () => {
    expect(refused('duplicate_fee_name', 'Fee 2: x').errors.fees).toEqual({
      [rows[1].key]: { name: 'Another fee already has this name.' },
    })
    expect(refused('invalid_fee_percent', 'Fee 1: x').errors.fees[rows[0].key]?.value).toContain('percent')
  })

  it('shows anything else above the form', () => {
    expect(refused('invalid_fee_name', 'Fee 9: x').message).toBe('Fee 9: x')
    expect(refused('invalid_request', 'Bad.').message).toBe('Bad.')
    expect(refused(undefined, 'No answer.').message).toBe('No answer.')
  })
})
