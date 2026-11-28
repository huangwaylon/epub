import { describe, expect, it, vi } from 'vitest'
import { lazy } from './lazy'

describe('lazy', () => {
  it('loads once and shares the promise', async () => {
    const loader = vi.fn(async () => 42)
    const get = lazy(loader)
    expect(await Promise.all([get(), get()])).toEqual([42, 42])
    expect(await get()).toBe(42)
    expect(loader).toHaveBeenCalledOnce()
  })

  it('retries after a rejection', async () => {
    const loader = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('chunk')
    const get = lazy(loader)
    await expect(get()).rejects.toThrow('offline')
    expect(await get()).toBe('chunk')
    expect(await get()).toBe('chunk')
    expect(loader).toHaveBeenCalledTimes(2)
  })
})
