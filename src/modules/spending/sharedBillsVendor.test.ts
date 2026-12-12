import { describe, expect, it } from 'vitest'
import { billBelongsElsewhere } from './sharedBills'

const water = { id: 'w', vendor: null, status: 'active' }
const heat = { id: 'h', vendor: 'Columbia Gas', status: 'active' }

describe('a bill uploaded under the wrong CODB item', () => {
  it('points a Columbia Gas bill to Heating', () => {
    expect(billBelongsElsewhere('COLUMBIA GAS of Ohio\nAmount due $84.10', water, [water, heat])).toBe(heat)
    expect(billBelongsElsewhere('City water and sewer\nAmount due $40', water, [water, heat])).toBeNull()
    expect(billBelongsElsewhere('Columbia Gas', heat, [water, heat])).toBeNull()
    expect(billBelongsElsewhere('Columbia Gas', water, [water, { ...heat, status: 'ended' }])).toBeNull()
  })
})
