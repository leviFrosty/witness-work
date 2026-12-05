import { create } from 'zustand'
import {
  stageIndex,
  type KeyChangeStage,
} from '@/lib/accountKey/keyChangeRecord'

export const useKeyChangeStatus = create<{ stage: KeyChangeStage | null }>(
  () => ({ stage: null })
)

export const isKeyChangeMigrating = (
  stage: KeyChangeStage | null = useKeyChangeStatus.getState().stage
) => stage !== null && stageIndex(stage) >= stageIndex('committed')
