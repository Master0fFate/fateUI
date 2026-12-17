import { z } from 'zod';
import { emptyInputSchema } from '../shared/contracts/ipc';
import { liveControlChannels, liveControlFeedSchema, liveControlInputSchema, liveControlStateSchema, type LiveControlApi } from '../shared/contracts/liveControl';
import { invoke, subscribe } from './transport';

export const liveControlApi: LiveControlApi = Object.freeze<LiveControlApi>({
  getLiveControlState: () => invoke(liveControlChannels.getState, emptyInputSchema, liveControlStateSchema),
  controlLiveControl: (input) => invoke(liveControlChannels.control, liveControlInputSchema, liveControlStateSchema, input),
  feedLiveControl: (input) => invoke(liveControlChannels.feed, liveControlFeedSchema, z.undefined(), input),
  onLiveControlState: (listener) => subscribe(liveControlChannels.state, liveControlStateSchema, listener),
});
