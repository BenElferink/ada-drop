import { useCallback, useEffect, useState } from 'react'
import poolPm from '@/utils/pool-pm'
import type { ChainLoad } from '@/@types'
import { StatusType } from '@/@types/status'

interface UseChainLoad {
  chainLoad: ChainLoad
  /** true until the first fetch settles, whether it worked or not */
  loading: boolean
  refetch: () => Promise<void>
  resolveChainLoadStatus: (percent: number) => StatusType
}

const EMPTY: ChainLoad = { load5m: 0, load1h: 0, load24h: 0 }

const fetchChainLoad = async (): Promise<ChainLoad> => {
  try {
    const data = await poolPm.getChainLoad()

    return {
      load5m: data.load_5m * 100,
      load1h: data.load_1h * 100,
      load24h: data.load_24h * 100,
    }
  } catch (error) {
    console.error(error)
    return EMPTY
  }
}

const resolveChainLoadStatus: UseChainLoad['resolveChainLoadStatus'] = (percent) => {
  return percent === 0 ? StatusType.Info : percent <= 50 ? StatusType.Success : percent <= 75 ? StatusType.Warning : StatusType.Error
}

export const useChainLoad = (): UseChainLoad => {
  const [chainLoad, setChainLoad] = useState<ChainLoad>(EMPTY)
  const [loading, setLoading] = useState(true)
  const refetch = useCallback(
    () =>
      fetchChainLoad().then((load) => {
        setChainLoad(load)
        setLoading(false)
      }),
    []
  )

  useEffect(() => {
    if (!chainLoad.load5m) refetch()
  }, [chainLoad, refetch])

  useEffect(() => {
    const interval = setInterval(refetch, 10 * 1000)
    return () => clearInterval(interval)
  }, [refetch])

  return {
    chainLoad,
    loading,
    refetch,
    resolveChainLoadStatus,
  }
}
