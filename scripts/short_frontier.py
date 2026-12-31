"""Research only. Pair short challengers with a fresh replay of the published accounts."""
from datetime import datetime, timezone
import sys
from publish_cycles import ProductionPublisher, OUT, Path, replay, json, os, np
from cycle_overlay import Overlay, ROOT, read
from cycle_fusion import sha

TRIALS = ('reclaim', 'rotation', 'quiet', 'restQuiet', 'restRepair', 'restDeep', 'restFlow')
MANAGED = ('carry', 'follow', 'cushion', 'cushionCarry', 'brake', 'brakeFollow')
RETEST = ('restRepair','confirm','dry','guarded','support','supportExit','confirmExit')
RECOVERY = ('weakOpen','deepOpen','flowOpen','flowHold','flowSolo','flowSoloOpen')
RECLAIM = ('wick','wickFlow','wickDry','wickExpand','wickSector','wickSupport')
RESET = ('breadthReset','dualReset','lowVolReset','sectorReset','costReset')
ABSORB = ('vwapReset','vwapFlow','vwapDry','vwapTest','vwapLimit','vwapTurn')
SIZING = ('sectorReset','vwapTest','halfTest','splitTest','relativeTest','pressureTest')
RISK = ('relativeTest','halfRiskTest','volRiskTest','tailRiskTest','pauseRiskTest','bidRiskTest')
LAUNCH = ('openPair','openFlow','openDry','openShock','openDeep','openDefense')
OPEN_RISK = ('openShock','shockBalance','shockQuiet','shockPair','shockReserve','shockFloor')
PAIR = ('shockPair','pairShallow','pairDeep','pairVol','pairQuiet','pairStage','pairHalf')
TURN = ('pairDeep','flipDeep','flipCrowd','flipDry','flipLowRisk','pairedTurns','pairedCrowd')
HARVEST = ('pairDeep','profitLock','firmClose','volumeRun','flowRun','weakClose','twoSided')
TAIL = ('pairDeep','fadeSize','brokenOpen','fadeOpen','stableBid','flowBid','supportBid')
CLUSTER = ('pairDeep','clusterCap','clusterWeak','clusterBid','clusterFlow','clusterDry','clusterRest')
QUALITY = ('clusterWeak','clusterRest','restThin','restCost','restBreadth','restLeader','restCalm','restAnchor')
RETENTION = ('restThin','thinOpen','thinSmall','thinProtect','thinLift','thinAverage','thinRange')
STABILITY = ('clusterWeak','thinLift','steadyFlow','steadyDry','steadyFloor','steadySector','steadyVol','steadyBrake')
REENTRY = ('clusterWeak','steadyBrake','resumeFlow','resumeFloor','resumeCalm','resumeTrend','extendCost','extendFlow')
DEFENSE = ('clusterWeak','steadyBrake','riskClose','riskFlow','riskVol','cashOpen','smallExit',
           'peerRest','peerDefense','peerExit')
SUPPORT = ('clusterWeak','steadyBrake','peerLift','addCost','addTurn','addPanic','addRelative','addDry')
CAPACITY = ('clusterWeak','peerLift','slotThree','slotRisk','basketHalf','basketThird','lockCost','lockDry','lockSoft')
RETEST_COST = ('peerLift','lockCost','bidBidirectional','bidStock','bidSector','bidRetest','bidContinuation','bidAccumulation')
RELATIVE = ('peerLift','bidSector','relCost','relShock','relFloor','relTurn','relDry','relBroad')
BASE_BUILD = ('peerLift','relCost','baseHold','baseTurn','baseDry','baseFlow','basePeers','baseFlush')
REBOUND_EXIT = ('peerLift','relCost','baseTurn','turnLimit','turnVol','turnRecover','turnFirm',
                'turnCarry','turnSoft','turnFloor')
GAP_SUPPORT = ('relCost','turnLimit','gapQuiet','gapBreadth','gapRepair','gapRelative','gapStable')
SHOCK_BOOK = ('relCost','gapRepair','shockCap','weakAuction','peerOpen','peerDry','shockPeer','shockDry')
EVENTS = ('relCost','gapRepair','eventOnly','eventRel','eventGap')
RECLAIM_EDGE = ('relCost','gapRepair','edgeSector','edgeWash','edgeHold','edgeFade','edgePair','edgeBoth')
WASH_HOLD = ('gapRepair','edgeWash','edgeHold','washHold','washFixed','washCost','washRange','washJoint')
WASH_SPREAD = ('gapRepair','washHold','washFixed','spreadFlow','spreadFloor','spreadPeers','spreadTwo','spreadGuard','spreadBreadth')
SIGNAL_ENTRY = ('washHold','washFixed','holdStage','fixedStage','holdSpring','fixedSpring','holdLeader','fixedLeader')
BREADTH_ENTRY = ('washHold','washFixed','holdReset','fixedReset','holdShelter','fixedShelter','holdShelf','fixedShelf')
QUEUE_ENTRY = ('washHold','washFixed','holdQueue','fixedQueue','holdFirm','fixedFirm','holdTest','fixedTest')
RESERVE_ENTRY = ('washHold','holdQueue','holdHalf','holdFull','holdSpare')
CATALYST = ('washHold','holdQueue','holdEvent','holdFlow','holdBoth')
DELAYED = ('washHold','holdQueue','holdEvent','holdWait','holdWaitTight','holdWaitBoth')
RECLAIMED = ('washHold','holdQueue','holdRest','holdRestDeep','holdRestBoth')
WATCH = ('washHold','holdQueue','holdRest','holdCarryFlow','holdBroadFlow','holdRenewFlow','holdRenewBoth')
STAGED = ('washHold','holdQueue','holdRest','holdCarryFlow','holdProbe','holdSupport','holdScale')
SIZED = ('washHold','holdQueue','holdRest','holdCarryFlow','holdRelativeProbe','holdCloseProbe','holdRiskProbe')
PROBES = STAGED[4:]+SIZED[4:]
PEER_SIGNAL = ('washHold','holdQueue','holdRest','holdCarryFlow','holdPeers','holdLead','holdRotation','holdMinute')
FLOOR_SIGNAL = ('washHold','holdQueue','holdRest','holdCarryFlow','holdFloor','holdPersist','holdTurn','holdMinute')
GAP_SIGNAL = PEER_SIGNAL[:4]+('holdGapTail','holdGapDrift','holdGapBoth')
TOUCH_SIGNAL = PEER_SIGNAL[:4]+('holdTouch5','holdTouch15')
SLICES = TOUCH_SIGNAL[:4]+('holdTouch15','holdSlices','holdSlicesGuard','holdSlicesEvent')
PERSISTENCE = SLICES+('holdFlowStay','holdRetouch','holdRetouchRisk')
RESILIENT = PEER_SIGNAL[:4]+('holdResist','holdResistWide','holdResistLow')
DEFENSIVE = PEER_SIGNAL[:4]+('holdRelative3','holdFund3','holdAbsorb3')
TREND_RESET = PEER_SIGNAL[:4]+('holdTrendReset','holdTrendLead','holdTrendQuiet')
DIFFUSION = PEER_SIGNAL[:4]+('holdResistWide','holdSpreadTurn','holdSpreadStay','holdSpreadRetest')
SETTLED = DIFFUSION[:5]+('holdSettled','holdSettledFlow')
PEER_ARMS = PEER_SIGNAL[4:]+FLOOR_SIGNAL[4:]+GAP_SIGNAL[4:]+RESILIENT[4:]+DEFENSIVE[4:]+TREND_RESET[4:]+DIFFUSION[5:]+SETTLED[5:]
GRADED = SETTLED[:5]+('holdGraded','wideGraded')
REPAIR = SETTLED[:5]+('holdRepairLead','holdRepairGap')
SHELTER = SETTLED[:5]+('holdBidFloor','holdBidTail','holdBidOpen')
CALM_BID = SHELTER[:6]+('holdBidCalm','holdBidNear','holdBidBoth')
PEER_ARMS += REPAIR[5:]+SHELTER[5:]+CALM_BID[6:]
PRESSURE = SETTLED[:5]+('wideMarket','wideSector','wideSupply','wideRecovery')
DISLOCATION = PRESSURE[:5]+('wideCrash','wideRepair','wideRelief','nearRepair')
WALK = SETTLED[:5]+('peerLeader','liquidityReversal','earningsDrift','newsResponse','annualWalk')
PEER_ARMS += WALK[5:]
REST_TRIALS = (RECLAIMED,WATCH,STAGED,SIZED,PEER_SIGNAL,FLOOR_SIGNAL,GAP_SIGNAL,TOUCH_SIGNAL,SLICES,PERSISTENCE,RESILIENT,DEFENSIVE,TREND_RESET,DIFFUSION,SETTLED,GRADED,REPAIR,SHELTER,CALM_BID,PRESSURE,DISLOCATION,WALK)
EVENT_QUEUES = (CATALYST,DELAYED,*REST_TRIALS)
QUEUES = (QUEUE_ENTRY,RESERVE_ENTRY,*EVENT_QUEUES)
FALLBACK_TRIALS = (SUPPORT,RELATIVE,BASE_BUILD,REBOUND_EXIT,GAP_SUPPORT,SHOCK_BOOK,EVENTS,RECLAIM_EDGE,WASH_HOLD,WASH_SPREAD,SIGNAL_ENTRY,BREADTH_ENTRY,*QUEUES)
LIFT_TRIALS = (STABILITY,REENTRY,DEFENSE,CAPACITY,RETEST_COST,*FALLBACK_TRIALS)
OPEN_TRIALS = (LAUNCH,OPEN_RISK,PAIR,TURN,HARVEST,TAIL,CLUSTER,QUALITY,RETENTION,*LIFT_TRIALS)
WINDOWS = ('all', 'stress', 'test', 'teststress', 'trailing', 'trailingstress')


def failures(base, trial):
    floors = {k: base[k] for k in ('entryDays', 'entries', 'drawdownPct')}
    floors['winPct'] = max(70, base['winPct'])
    floors['netPct'] = max(50, base['netPct'])
    return [k for k, floor in floors.items() if trial[k] is None or not trial[k] >= floor]


def harvest_target(name, base, gain, location, volume, stock, sector):
    # Freeze the next session's limit after the entry close, not at tomorrow's high.
    if name == 'pairDeep' or not np.isfinite([gain,location,volume]).all() or volume<=0:
        return base
    if name in ('weakClose','twoSided') and gain<0 and location<.35:
        return min(base,.008)
    if gain<=0:
        return base
    if name=='profitLock':
        return max(base,min(.05,gain*.8))
    if location>=.7 and (name=='firmClose' or
            (name in ('volumeRun','twoSided') and 1.5<=volume<=4) or
            (name=='flowRun' and stock>0 and sector>0)):
        return max(base,min(.06,gain+.01))
    return base


def tail_plan(name,c,a):
    i=c['i']
    if name in ('brokenOpen','fadeOpen','stableBid','flowBid','supportBid'):
        for code,(_,cost,_,mark,_,entry) in a.book.items():
            if entry==c['day_str'] and mark<.98*cost and c['location'][c['codes'].get_loc(code)]<.25:
                a.exit_targets[code]=None
    for code in a.orders:
        j=c['codes'].get_loc(code)
        location=c['location'][j]
        if name not in ('pairDeep','brokenOpen') and location<.25 and c['intraday'][i,j]<-.03:
            a.order_weights[code]=.1
        if location>=.6 and 0<c['share_ratio'][i,j]<1:
            if (name=='stableBid' or
                (name=='flowBid' and c['stock_net'][i-1,j]>0 and c['sector_net'][i-1,j]>0) or
                (name=='supportBid' and c['low'][i,j]<=c['vwap'][i,j]<c['close'][i,j])):
                a.order_bids[code]=.995


def resting_exit(name,base,gain,location,above_average):
    if name=='thinOpen':
        return None
    if name=='thinSmall' and 0<gain<.015:
        return min(base,.008)
    if name=='thinProtect' and 0<gain<.015:
        return None
    if name=='thinLift' and 0<gain<.015:
        return min(base,max(.006,gain))
    if name=='thinAverage' and above_average is False:
        return min(base,.008)
    if name=='thinRange' and location<.6:
        return min(base,.008)
    return base


def stable_order(name,c,a,j):
    i=c['i']
    if name=='steadyFlow':
        return c['stock_net'][i-3:i,j].sum()>0 and c['sector_net'][i-3:i,j].sum()>0
    if name=='steadyDry':
        return c['share_ratio'][i,j]<c['share_ratio'][i-1,j]
    if name=='steadyFloor':
        return c['low'][i,j]>=c['low'][i-1,j] and c['close'][i,j]>=c['vwap'][i,j]
    if name=='steadySector':
        return c['sector_up'][j]>=c['rising']
    if name=='steadyVol':
        return 0<c['vol'][i,j]<=.03
    if name=='steadyBrake':
        return a.nav>=.95*a.peak
    if name in REENTRY[2:]:
        if a.nav>=.95*a.peak:
            return True
        if name.startswith('extend') or not c['close'][i,j]>=c['vwap'][i,j]>0:
            return False
        if name=='resumeFlow':
            return stable_order('steadyFlow',c,a,j)
        if name=='resumeFloor':
            return stable_order('steadyFloor',c,a,j)
        if name=='resumeCalm':
            return stable_order('steadyVol',c,a,j) and c['downside'][i,j]<.5
        return c['risk'][c['day']] and c['rising']>.5
    return True


def defense_plan(name,c,a):
    i=c['i']
    for code,(_,cost,_,mark,_,entry) in a.book.items():
        if entry!=c['day_str']:
            continue
        gain=mark/cost-1
        if name=='cashOpen' and gain>=.015:
            a.exit_targets[code]=None
        if name in ('smallExit','peerExit','peerLift') and 0<gain<.015:
            a.exit_targets[code]=min(a.exit_targets[code],max(.006,gain))
    ids=c['codes'].get_indexer(a.orders)
    groups=c['industry'][i-1,ids]
    seen=set()
    for code,j,g in zip(a.orders,ids,groups):
        weak=c['close'][i,j]<c['vwap'][i,j] and c['location'][j]<.35
        if ((name in ('riskClose','peerDefense','peerExit') and weak and c['share_ratio'][i,j]>=1)
                or (name=='riskFlow' and weak and c['sector_net'][i-1,j]<0)
                or (name=='riskVol' and weak and c['vol'][i,j]>.03)):
            a.order_weights[code]=min(.1,a.order_weights.get(code,.2))
        # Only the first eligible member of a repeated industry gets an additional resting bid.
        if (name.startswith('peer') and a.nav>=.95*a.peak and g>0 and g not in seen
                and (groups==g).sum()>1 and c['stock_net'][i-1,j]>0 and c['sector_net'][i-1,j]>0
                and c['location'][j]>=.6 and 0<c['share_ratio'][i,j]<1
                and c['close'][i,j]>=c['vwap'][i,j]>0):
            seen.add(g)
            a.day_limit=True
            if a.resting is None:
                a.resting=set()
            a.resting.add(code)


def capacity_plan(name,c,a):
    i=c['i']
    if name.startswith('lock'):
        for code,(_,cost,_,mark,_,entry) in a.book.items():
            if entry!=c['day_str'] or not 0<mark/cost-1<.015:
                continue
            j=c['codes'].get_loc(code)
            if ((name=='lockCost' and c['close'][i,j]<c['vwap'][i,j])
                or (name=='lockDry' and 0<c['share_ratio'][i,j]<1)
                or (name=='lockSoft' and c['location'][j]<.5)):
                a.exit_targets[code]=min(a.exit_targets[code],.006)
        return
    if len(a.orders)<3:
        return
    if name=='slotThree' or (name=='slotRisk' and c['rising']<.3):
        a.orders=a.orders[:2]
        if a.resting is not None:
            a.resting.intersection_update(a.orders)
    elif name in ('basketHalf','basketThird'):
        cap=(.5 if name=='basketHalf' else 1/3)/len(a.orders)
        for code in a.orders:
            a.order_weights[code]=min(a.order_weights.get(code,.2),cap)


def additional_bid(name,c,a):
    # No change to opening bids. Enable one additional resting order at the same limit.
    if a.nav<.95*a.peak:
        return
    i=c['i']
    for code in a.orders:
        if code in (a.resting or ()) or code in a.book:
            continue
        j=c['codes'].get_loc(code)
        if not (0<c['share_ratio'][i,j]<1 and c['close'][i,j]>=c['vwap'][i,j]>0
                and c['location'][j]>=.5):
            continue
        stock,sector=c['stock_net'][i-1,j],c['sector_net'][i-1,j]
        if not (np.isfinite(stock) and np.isfinite(sector)):
            continue
        if name=='bidBidirectional':
            allow=stock>0 and sector>0
        elif name=='bidStock':
            allow=stock>0 and c['sector_up'][j]>=c['rising']
        elif name=='bidSector':
            allow=sector>0 and c['residual'][i,j]>0
        elif name=='bidRetest':
            allow=stock>0 and c['low'][i,j]>=c['low'][i-1,j]
        elif name=='bidContinuation':
            allow=sector>0 and c['stock_net'][i-3:i,j].sum()>0
        else:
            allow=stock>0 and c['share_ratio'][i,j]<c['share_ratio'][i-1,j]
        if allow:
            a.day_limit=True
            if a.resting is None:
                a.resting=set()
            a.resting.add(code)
            return


def rebound_exit(name,c,a):
    i=c['i']
    for code,(_,cost,_,mark,_,entry) in a.book.items():
        if entry!=c['day_str']:
            continue
        j=c['codes'].get_loc(code)
        gain=mark/cost-1
        loc=c['location'][j]
        avg=c['vwap'][i,j]
        supported=c['close'][i,j]>=avg>0 and loc>=.6
        if name=='turnRecover' and -.03<gain<=0 and supported:
            a.exit_targets[code]=.02
        elif name=='turnFirm' and gain>0 and supported and 0<c['share_ratio'][i,j]<1:
            a.exit_targets[code]=max(a.exit_targets[code],min(.05,gain+.005))
        elif name=='turnCarry' and gain>=.015 and supported and c['sector_net'][i-1,j]>0:
            a.exit_targets[code]=None
        elif name=='turnSoft' and -.03<gain<=0 and loc<.35:
            a.exit_targets[code]=min(.008,a.exit_targets[code])
        elif name=='turnFloor' and gain<=-.03 and loc<.25 and c['close'][i,j]<avg:
            a.exit_targets[code]=.006


def shock_book(name,c,a):
    i=c['i']
    if name in ('shockCap','shockPeer','shockDry') and c['rising']<.2 and len(a.orders)>=3:
        for code in a.orders:
            a.order_weights[code]=min(a.order_weights.get(code,.2),.3/len(a.orders))
    if name in ('weakAuction','shockPeer','shockDry'):
        for code,(_,cost,_,mark,_,entry) in a.book.items():
            if entry!=c['day_str'] or mark>=cost:
                continue
            j=c['codes'].get_loc(code)
            if c['close'][i,j]<c['vwap'][i,j] and c['location'][j]<.25 and c['sector_up'][j]<.3:
                a.exit_targets[code]=None


def peer_bid(c,dry):
    # Only the opening print and previously completed sessions are available.
    i=c['i']
    gap=c['gap'][i]
    group=c['industry'][i-1]
    active=(group>0) & (c['st'][i-1]==0) & np.isfinite(gap)
    peers=np.bincount(group[active & (gap>.01)],minlength=int(group.max())+1)
    mask=(active & (gap>.01) & (gap<.04) & (peers[np.maximum(group,0)]>=3)
          & (c['stock_net'][i-1]>0) & (c['sector_net'][i-1]>0)
          & (c['strength'][i-1]<0) & (c['strength'][i-1]>-.06)
          & (c['liquid'][i-1]>=3e8) & c['quality'][i-1])
    if dry:
        mask &= (c['share_ratio'][i-1]>0) & (c['share_ratio'][i-1]<1)
    return {c['codes'][j]:float((1+gap[j])*.98) for j in replay.candidates(c['liquid'][i-1],mask)[:1]}


def wash_bid(name,avg,close):
    if name=='washFixed':
        return .98
    if name in ('washCost','washJoint') and 0<avg<=close:
        return min(.985,max(.965,.99*avg/close))
    return .97


def pressure_exit(name,c,a):
    # At the entry close only; a blocked exit must remain on the book.
    i=c['i']
    for code,(_,cost,_,mark,_,entry) in a.book.items():
        if entry!=c['day_str']:
            continue
        j=c['codes'].get_loc(code)
        market=c['rising']<.25 and c['rising']<c['advance'][i-1]
        sector=c['sector_up'][j]<.30 and c['sector_net'][i-1,j]<0
        supply=(0<c['close'][i,j]<c['vwap'][i,j] and c['location'][j]<.25
                and c['share_ratio'][i,j]>=1)
        if name in DISLOCATION[5:]:
            returns=c['strength'][i]
            count=np.isfinite(returns).sum()
            crash=market and count>0 and (returns<=-.05).sum()>=.2*count
            if crash:
                a.exit_targets[code]=None
            elif name!='wideCrash' and mark<cost and not supply and c['sector_up'][j]>.5:
                a.exit_targets[code]=.005
            elif name=='wideRelief' and mark>=cost and not sector and not supply and c['location'][j]>=.75:
                a.exit_targets[code]=max(.02,a.exit_targets[code] or 0)
        elif name=='wideRecovery':
            if supply and (market or sector):
                a.exit_targets[code]=None
            elif mark<cost and not supply and c['sector_up'][j]>.5:
                a.exit_targets[code]=.005
        elif {'wideMarket':market,'wideSector':sector,'wideSupply':supply}[name]:
            a.exit_targets[code]=None


def edge_exit(name,c,a):
    i=c['i']
    for code,(_,cost,_,mark,_,entry) in a.book.items():
        if entry!=c['day_str']:
            continue
        j=c['codes'].get_loc(code)
        gain=mark/cost-1
        strong=(c['close'][i,j]>c['vwap'][i,j]>0 and c['location'][j]>=.75 and
                c['sector_up'][j]>.5 and c['sector_net'][i-1,j]>0)
        if name!='edgeFade' and strong and gain>=.01 and 0<c['share_ratio'][i,j]<1.5:
            step=.01
            if name in ('washRange','washJoint') and np.isfinite(c['vol'][i,j]):
                step=min(.02,max(.005,.5*c['vol'][i,j]))
            a.exit_targets[code]=max(a.exit_targets[code],min(.05,gain+step))
        elif name in ('edgeFade','edgePair','edgeBoth') and gain>0 and c['close'][i,j]<c['vwap'][i,j] and c['location'][j]<.5:
            a.exit_targets[code]=None


def cluster_plan(name,c,a):
    if name in WASH_SPREAD[3:]:
        name='washHold'
    if name in RECLAIM_EDGE[2:]+WASH_HOLD[3:]:
        cluster_plan('relCost',c,a)
        if name in RECLAIM_EDGE[4:]+WASH_HOLD[3:]:
            edge_exit(name,c,a)
        return
    if name in SHOCK_BOOK[2:]:
        cluster_plan('relCost',c,a)
        shock_book(name,c,a)
        return
    if name in GAP_SUPPORT[2:]:
        name='relCost'
    if name in REBOUND_EXIT[3:]:
        cluster_plan('relCost',c,a)
        rebound_exit(name,c,a)
        return
    if name in RELATIVE[2:]+BASE_BUILD[2:]:
        name='bidSector'
    if name in RETEST_COST[2:]:
        cluster_plan('lockCost',c,a)
        additional_bid(name,c,a)
        return
    if name in CAPACITY[2:]:
        cluster_plan('peerLift',c,a)
        capacity_plan(name,c,a)
        return
    if name in SUPPORT[2:]:
        name='peerLift'
    if name in DEFENSE[2:] or name=='peerLift':
        cluster_plan('steadyBrake',c,a)
        defense_plan(name,c,a)
        return
    guard=name
    if name in RETENTION or name in STABILITY[2:] or name in REENTRY[2:]:
        name='restThin'
    if name=='pairDeep':
        return
    i=c['i']
    ids=c['codes'].get_indexer(a.orders)
    groups=c['industry'][i-1,ids]
    for code,j,group in zip(a.orders,ids,groups):
        if group>0 and (groups==group).sum()>=2:
            if name=='clusterCap' or (c['sector_net'][i-1,j]<0 and c['location'][j]<.25):
                a.order_weights[code]=.2/(groups==group).sum()
            continue
        if name in ('clusterCap','clusterWeak'):
            continue
        if not c['location'][j]>=.6 and not (guard=='extendCost' and c['location'][j]>=.5
                and c['close'][i,j]>=c['vwap'][i,j]>0):
            continue
        if not (c['stock_net'][i-1,j]>0 and c['sector_net'][i-1,j]>0):
            if not (guard=='extendFlow' and c['stock_net'][i-1,j]>0 and stable_order('steadyFlow',c,a,j)
                    and c['close'][i,j]>=c['vwap'][i,j]>0):
                continue
        if name=='clusterDry' and not 0<c['share_ratio'][i,j]<1:
            continue
        if name in QUALITY:
            if name=='restThin' and not 0<c['share_ratio'][i,j]<1:
                continue
            if not stable_order(guard,c,a,j):
                continue
            if name=='restCost' and not c['low'][i,j]<=c['vwap'][i,j]<c['close'][i,j]:
                continue
            if name=='restBreadth' and not c['sector_up'][j]>.5:
                continue
            if name=='restLeader' and not c['residual'][i,j]>0:
                continue
            if name=='restCalm' and not c['downside'][i,j]<.5:
                continue
            if name=='restAnchor':
                anchor=c['vwap'][i,j]/c['close'][i,j]
                if not 0<anchor:
                    continue
                a.order_bids[code]=min(.99,anchor)
            a.day_limit=True
            if a.resting is None:
                a.resting=set()
            a.resting.add(code)
        else:
            a.order_bids[code]=1 if name=='clusterFlow' else .995


def launch_orders(c, name):
    if any(name in group for group in (HARVEST,TAIL,CLUSTER,QUALITY,RETENTION,*LIFT_TRIALS)):
        name='pairDeep'
    # At the opening print only. No current-day high, low, turnover, flows or close.
    i = c['i']
    gap = c['gap'][i]
    group = c['industry'][i-1]
    high_open = (gap >= .02) & (gap <= .06)
    peers = np.bincount(group[high_open & (group > 0)], minlength=int(group.max())+1)
    mask = high_open & (group > 0) & (peers[np.maximum(group,0)] >= 2)
    liquid = c['liquid'][i-1]
    prior = c['strength'][i-1]
    mask &= (liquid>=3e8) & (c['st'][i-1]==0) & (prior<0) & (prior>-.06) & c['quality'][i-1]
    if name in TURN and name != 'pairDeep':
        # A gap after outflows is not confirmation of a current-day inflow.
        s,b = c['stock_net'][i-1],c['sector_net'][i-1]
        negative = (s<0) & (b<0)
        if name in ('flipCrowd','pairedCrowd'):
            negative &= peers[np.maximum(group,0)] >= 3
        if name == 'flipDry':
            negative &= c['share_ratio'][i-1] < 1
        if name == 'flipLowRisk':
            negative &= (c['vol'][i-1] < .03) & (c['downside'][i] < .5)
        if name.startswith('paired'):
            negative |= (s>0) & (b>0)
        mask &= (min(c['advance'][i-3:i]) < .2) & negative
    elif name in PAIR:
        mask &= (min(c['advance'][i-3:i]) < .2) & (c['stock_net'][i-1]>0) & (c['sector_net'][i-1]>0)
        if name == 'pairQuiet':
            mask &= c['share_ratio'][i-1] < 1
        elif name == 'pairStage':
            mask &= np.all(c['stock_net'][i-3:i]>0,axis=0)
    elif name == 'openFlow':
        mask &= (c['stock_net'][i-1]>0) & (c['sector_net'][i-1]>0)
    elif name == 'openDry':
        mask &= c['share_ratio'][i-1] < 1
    elif name == 'openShock' or name.startswith('shock'):
        mask &= min(c['advance'][i-3:i]) < .2
        if name == 'shockBalance':
            mask &= (c['downside'][i] < .5) & (c['vol'][i-1] < .03)
        elif name == 'shockQuiet':
            mask &= c['share_ratio'][i-1] < 1
    elif name == 'openDefense':
        mask &= (c['downside'][i]<.5) & (c['vol'][i-1]<.03)
    if name == 'pairVol':
        return {c['codes'][j]:float((1+gap[j])*replay.volatility_bid(c['vol'][i-1,j]))
                for j in replay.candidates(liquid,mask) if np.isfinite(c['vol'][i-1,j])}
    discount = .02 if name in ('openDeep','shockFloor')+TURN else .005 if name=='pairShallow' else .01
    return {c['codes'][j]:float((1+gap[j])*(1-discount)) for j in replay.candidates(liquid,mask)}


def gap_support(c,name,mask):
    i=c['i']
    # Exclude the signal session from the prior 20 opening gaps.
    if i<20:
        return np.zeros_like(mask)
    gaps=c['gap'][i-20:i]
    quiet=np.isfinite(gaps).all(axis=0) & ((gaps<-.02).sum(axis=0)<=1)
    if name=='gapQuiet':
        return mask & quiet & (c['gap'][i]<-.02) & (c['intraday'][i]>0)
    if name=='gapBreadth':
        return mask & quiet & (c['sector_up']>.5) & (c['intraday'][i]>0)
    if name=='gapRepair':
        return mask & quiet & (c['gap'][i]<-.01) & (c['intraday'][i]>.01)
    if name=='gapRelative':
        return mask & quiet & (c['residual'][i]>0) & (c['low'][i]>=c['low'][i-1])
    return mask & quiet & (c['downside'][i]<.5) & (c['location']>=.75)


def base_order(c,name):
    # Rank with lagged liquidity. The current day's fund totals are not used.
    i=c['i']
    shares=c['share_ratio'][i]
    group=c['industry'][i-1]
    mask=(c['tradeable'] & (c['liquid'][i]>=3e8) & (group>0)
          & (c['strength'][i]>-.06) & (c['strength'][i]<-.01)
          & (c['stock_net'][i-1]>0) & (c['sector_net'][i-1]>0)
          & (shares>0) & (shares<1) & (c['location']>=.6)
          & (c['close'][i]>=c['vwap'][i]) & (c['vwap'][i]>0))
    if name in GAP_SUPPORT[2:]:
        mask=gap_support(c,name,mask)
    elif name=='baseHold':
        mask &= (c['trend'][i]>0) & (c['low'][i]>=c['low'][i-1])
    elif name=='baseTurn':
        mask &= (c['gap'][i]<-.02) & (c['intraday'][i]>0)
    elif name=='baseDry':
        mask &= (c['share_ratio'][i-1]>=1.5) & (c['share_ratio'][i-1]<=4)
    elif name=='baseFlow':
        mask &= (c['stock_net'][i-3:i].sum(axis=0)>0) & (c['sector_net'][i-3:i].sum(axis=0)>0)
    elif name=='basePeers':
        mask &= (c['sector_up']>.5) & (c['month'][i]>c['peer_return'])
    elif name=='baseFlush':
        mask &= (c['rising']<.3) & (c['location']>=.75)
    return c['codes'][replay.candidates(c['liquid'][i],mask)[:1]].tolist()


def spread_orders(c,name,mask):
    i=c['i']
    if name in ('spreadTwo','spreadGuard','spreadBreadth'):
        chosen={}
        for j in replay.candidates(c['liquid'][i],mask):
            chosen.setdefault(c['industry'][i-1,j],c['codes'][j])
            if len(chosen)==2:
                break
        return list(chosen.values())
    return c['codes'][replay.candidates(c['liquid'][i],mask)[:1]].tolist()


def spread_bid(c,name,j):
    i=c['i']
    flow=c['stock_net'][i-1,j]>0
    floor=c['low'][i,j]>=c['low'][i-1,j]
    peers=c['sector_up'][j]>=c['rising']
    allow={'spreadFlow':flow,'spreadFloor':floor,'spreadPeers':peers,'spreadTwo':True,
           'spreadGuard':floor and peers,'spreadBreadth':flow and peers}
    return .98 if allow[name] else .97


def probe_weight(c,j,variant):
    # Before the opening only yesterday's completed bar is available.
    i=c['i']-1
    if variant=='holdRelativeProbe':
        strong=c['residual'][i,j]>0
    elif variant=='holdCloseProbe':
        lo,hi=c['low'][i,j],c['high'][i,j]
        strong=hi>lo and c['close'][i,j]>=lo+.75*(hi-lo)
    elif variant=='holdRiskProbe':
        strong=c['downside'][i,j]<.5
    else:
        return .1
    return .15 if strong else .05


def queue_order(a,c,choices,variant,base):
    reserve=variant in RESERVE_ENTRY[2:]
    open_only=bool(a.orders and not a.day_limit)
    if (a.book and variant!='holdSpare') or a.nav<.95*a.peak:
        return 'risk'
    if len(a.orders)+len(a.book)>=4 or (open_only and not reserve):
        return 'occupied'
    code=next((x for x in choices if x not in a.orders and x not in a.book),None)
    if not code:
        return 'duplicate'
    weight=.1 if (open_only or a.book) and variant!='holdFull' else .2
    if a.cash<len(a.orders)*(.2*a.nav+10)+weight*a.nav+10:
        return 'cash'
    j=c['codes'].get_indexer([code])[0]
    i=c['i']
    if j<0 or not -.02<c['gap'][i,j]<.02:
        return 'gap'
    if variant=='holdBidOpen' and c['gap'][i,j]<0:
        return 'weak'
    if variant.endswith('Firm') and not (c['stock_net'][i-1,j]>0 and c['gap'][i,j]>=0):
        return 'weak'
    bid=wash_bid(base,0,0)
    if variant in RECLAIMED[2:]+WATCH[3:]+PROBES+PEER_ARMS:
        if variant in PROBES:
            weight=probe_weight(c,j,variant)
            if variant=='holdSupport' and not c['gap'][i,j]>=0:
                return 'weak'
        bid=.985 if variant=='holdRestDeep' else .99
        if c['gap'][i,j]<=bid-1:
            return 'gap'
    if variant.endswith('Test') and c['stock_net'][i-1,j]>0:
        bid+=.005
    if open_only:
        # Only the appended order may use a post-open low.
        a.resting=set()
    if weight<.2:
        a.order_weights[code]=weight
    a.orders.append(code)
    a.order_bids[code]=bid
    if a.resting is not None:
        a.resting.add(code)
    a.day_limit=True
    return code


def scale_position(a,c,code,row):
    # Only a single reserved order, no sale proceeds or prior lots.
    from cycle_account import fee,limit
    import subprocess
    day=c['day_str']
    if a.orders!=[code] or a.book:
        return 'occupied'
    if not (Path('data/minute-funds')/day/'observations'/(code+'.jsonl')).exists():
        return 'no_tape'
    c['add_bars']([code])
    if code not in c['bars']:
        return 'missing'
    op,_,adj,prev,st,high,low=c['bars'][code]
    bid=int(prev/adj*row['bid']*100+.0001)/100
    if st or not 0<bid<op or low*(1+a.slip)>=bid-.005:
        return 'no_probe'
    weight=row.get('weight',.1)
    qty=int(weight*a.nav/bid/100)*100
    minimum=200 if code.startswith('688') else 100
    if qty<minimum:
        return 'size'
    hit=json.loads(subprocess.check_output(['node','scripts/audit-overnight.js','--stage',
        day,code,str(bid),str(a.slip),str(qty)]))
    if not hit:
        return 'unconfirmed'
    row['evidence']=hit
    price=hit['limit']
    if not (low<=hit['price']<=high and hit['price']*(1+a.slip)<price-.005
            and bid<=price<prev/adj*(1+limit(code,day))-.005):
        return 'not_crossed'
    extra=int(round(.2-weight,2)*a.nav/price/100)*100
    if extra<minimum or extra>hit['shares']*.01:
        return 'size'
    cost=sum(p*n+fee(p*n,False,day,code,n) for p,n in [(bid,qty),(price,extra)])
    if cost>a.cash:
        return 'cash'
    a.cash-=cost
    a.book[code]=(len(a.daily),cost,(qty+extra)/adj,(qty+extra)*op,a.daily[-1][0],day)
    a.orders=[]
    return 'scaled'


def peer_support(group,net):
    valid=(group>0)&np.isfinite(net)
    g=np.where(valid,group,0)
    n=np.bincount(g)[g]-1
    positive=np.bincount(g,weights=net>0)[g]-(net>0)
    total=np.bincount(g,weights=np.where(valid,net,0))[g]-net
    return valid & (n>=5) & (2*positive>n) & (total>0)


def walk_score(base, challenger, year):
    # Only closed, incremental trades. Year boundary orders keep their original rule.
    start,end=str(year-3),str(year)
    existing={(code,entry) for code,_,entry,*_ in base if start<=entry<end}
    extra=[(entry[:4],float(net)) for code,_,entry,exit_day,_,net in challenger
           if start<=entry<=exit_day<end and (code,entry) not in existing]
    by_year={y:sum(r for d,r in extra if y==d) for y in sorted({d for d,_ in extra})}
    robust=sum(by_year.values())-max((r for _,r in extra),default=0)
    return dict(n=len(extra),years=by_year,exBest=robust,
                score=robust/len(extra) if len(extra)>=8 and sum(v>0 for v in by_year.values())>=2 and robust>0 else 0)


def walk_signal(c,name):
    i=c['i']
    if not name or i<2 or (name=='newsResponse' and not c['announced']):
        return []
    breadth=c['advance']
    if breadth[i]<.4 and breadth[i]<=breadth[i-1]:
        return []
    group=c['industry'][i-1]
    move=c['strength'][i]
    excess=move-replay.peer_mean(group,move)
    prev=c['strength'][i-1]
    vol=c['vol'][i-1]
    size=c['share_ratio'][i]
    mask=(c['tradeable'] & (c['location']>.6) & (c['close'][i]>c['vwap'][i])
          & (vol>0) & (size>0) & (size<4) & (move<.04) & (excess>0))
    if name=='liquidityReversal':
        shock=replay.peer_mean(group,prev)-prev
        mask &= (shock>vol) & (prev<0) & (c['share_ratio'][i-1]>1.5) & (size<1) & (move>0)
        score=shock/vol
    elif name=='peerLeader':
        lead=c['month'][i-1]-replay.peer_mean(group,c['month'][i-1])
        mask &= (lead>0) & (c['sector_up']>.5) & (c['sector_net'][i-1]>0) & (size<1) & (c['gap'][i]<0)
        score=lead/vol
    elif name=='earningsDrift':
        mask &= (c['age'][i]<=15) & (c['accel'][i]>0) & (c['cash'][i]>0) & (c['month'][i]<c['peer_return'])
        score=c['accel'][i].clip(0,2)/vol
    else:
        mask &= c['codes'].isin(c['announced']) & (size>1) & (c['month'][i-1]<replay.peer_mean(group,c['month'][i-1]))
        score=excess/vol
    return c['codes'][replay.candidates(score,mask)[:3]].tolist()


def peer_signal(c,name):
    i=c['i']
    if i<3:
        return []
    flow=c['stock_net'][i-1]
    low=c['low'][i]*c['adj'][i]
    prev=c['close'][i-1]*c['adj'][i-1]
    if name in DEFENSIVE[4:]+TREND_RESET[4:]:
        group=c['industry'][i-1]
        prior=np.prod(1+c['strength'][i-3:i],axis=0)-1
        peers=replay.peer_mean(group,prior)
        same=(c['industry'][i-3:i]==group).all(axis=0)
        mask=(same & c['tradeable'] & (c['liquid'][i]>=3e8) & (flow>0) & (c['sector_net'][i-1]>0)
              & peer_support(group,flow) & (peers<0) & (prior>peers) & (prior<.02)
              & (c['sector_up']>.5) & (low<prev) & (c['strength'][i]<.02)
              & (c['location']>=.65) & (c['vwap'][i]>0) & (c['close'][i]>c['vwap'][i])
              & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1))
        if name=='holdFund3':
            mask &= (c['stock_net'][i-3:i].sum(axis=0)>0) & (c['sector_net'][i-3:i].sum(axis=0)>0)
        if name=='holdAbsorb3':
            mask &= (c['intraday'][i]>0) & (c['downside'][i]<.5)
        if name in TREND_RESET[4:]:
            # First negative three-session industry return in the prior week.
            if i<8 or not mask.any():
                return []
            mask &= (c['peer_return']>0) & (c['strength'][i]>0) & (c['intraday'][i]>0)
            mask &= (c['industry'][i-8:i]==group).all(axis=0)
            for offset in range(1,6):
                change=np.prod(1+c['strength'][i-3-offset:i-offset],axis=0)-1
                mask &= replay.peer_mean(group,change)>=0
            if name=='holdTrendLead':
                mask &= c['month'][i]>c['peer_return']
            if name=='holdTrendQuiet':
                mask &= (c['downside'][i]<.5) & (c['share_ratio'][i]<c['share_ratio'][i-1])
        return c['codes'][replay.candidates(prior-peers,mask)[:3]].tolist()
    if name in SHELTER[5:]+CALM_BID[6:]:
        wide=peer_signal(c,'holdResistWide')
        if wide or i<20:
            return wide
        # A resting bid must sit inside two completed sessions of price support.
        bid=.99*c['close'][i]*c['adj'][i]
        group=c['industry'][i-1]
        mask=(c['tradeable'] & (c['liquid'][i]>=3e8) & (c['sector_net'][i-1]>0)
              & (flow>0) & peer_support(group,flow) & (c['sector_up']>.5)
              & (c['low'][i-1]*c['adj'][i-1]<=low) & (low<=bid) & (bid<prev)
              & (c['strength'][i]>-.02) & (c['intraday'][i]>0)
              & (c['vwap'][i]>0) & (c['close'][i]>c['vwap'][i]) & (c['location']>=.75)
              & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1)
              & (c['share_ratio'][i]<c['share_ratio'][i-1]))
        if name in ('holdBidCalm','holdBidBoth'):
            mask &= (c['vol'][i]>0) & (c['vol'][i]<.03) & (c['max_gain'][i]<.07)
        if name in ('holdBidNear','holdBidBoth'):
            mask &= bid<=1.01*low
        if name in ('holdBidTail','holdBidOpen'):
            returns=c['strength'][i-19:i+1,mask]
            mask[mask]=np.isfinite(returns).all(axis=0) & (returns.min(axis=0)>-.05) & (c['downside'][i,mask]<.5)
        return c['codes'][replay.candidates(c['liquid'][i],mask)[:3]].tolist()
    if name in REPAIR[5:]:
        wide=peer_signal(c,'holdResistWide')
        if wide or i<20 or not (min(c['advance'][i-3:i])<.25 and c['rising']>c['advance'][i-1]):
            return wide
        group=c['industry'][i-1]
        prior=c['strength'][i-1]
        peers=replay.peer_mean(group,prior)
        mask=(c['tradeable'] & (c['liquid'][i]>=3e8) & (c['sector_net'][i-1]>0)
              & (flow>0) & (peers<0) & (prior>peers) & (c['sector_up']>.5)
              & (low<prev) & (c['intraday'][i]>0) & (c['strength'][i]<.02)
              & (c['vwap'][i]>0) & (c['close'][i]>c['vwap'][i]) & (c['location']>=.65)
              & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1))
        if name=='holdRepairGap':
            gaps=c['gap'][i-19:i+1,mask]
            mask[mask]=np.isfinite(gaps).all(axis=0) & ((gaps<=-.01).sum(axis=0)<=2)
        return c['codes'][replay.candidates(prior-peers,mask)[:3]].tolist()
    if name in SETTLED[5:]:
        wide=peer_signal(c,'holdResistWide')
        if wide:
            return wide
        group=c['industry'][i-2]
        earlier=c['stock_net'][i-2]
        # The first recovery must survive a second session without breaking its low.
        mask=((group==c['industry'][i-1]) & peer_support(group,earlier)
              & (c['sector_net'][i-2]>0) & (c['sector_net'][i-1]>0)
              & (c['low'][i-1]*c['adj'][i-1]<.99*c['close'][i-2]*c['adj'][i-2])
              & (c['vwap'][i-1]>0) & (c['close'][i-1]>c['vwap'][i-1])
              & (low>c['low'][i-1]*c['adj'][i-1]) & (low<prev)
              & (c['vwap'][i]>0) & (c['close'][i]>c['vwap'][i])
              & (c['strength'][i]>=0) & (c['strength'][i]<.02) & (c['location']>=.65)
              & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1)
              & c['tradeable'] & (c['liquid'][i]>=3e8) & (c['sector_up']>.5))
        if name=='holdSettledFlow':
            mask &= (flow>0) & (flow>earlier)
        return c['codes'][replay.candidates(c['liquid'][i],mask)[:3]].tolist()
    if name in DIFFUSION[5:]:
        group=c['industry'][i-1]
        stable=group==c['industry'][i-2]
        earlier=c['stock_net'][i-2]
        # Only peers observed on both dates count toward the breadth change.
        common=stable & np.isfinite(flow) & np.isfinite(earlier)
        now=peer_support(group,np.where(common,flow,np.nan))
        before=peer_support(group,np.where(common,earlier,np.nan))
        mask=(common & now & (flow>0) & (c['sector_net'][i-1]>0)
              & c['tradeable'] & (c['liquid'][i]>=3e8) & (c['sector_up']>.5)
              & (low<prev) & (c['intraday'][i]>0) & (c['strength'][i]<.02)
              & (c['location']>=.65) & (c['vwap'][i]>0) & (c['close'][i]>c['vwap'][i])
              & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1))
        if name=='holdSpreadRetest':
            mask &= ((low>c['low'][i-1]*c['adj'][i-1]) & (c['low'][i-1]<c['vwap'][i-1])
                     & (c['close'][i-1]>c['vwap'][i-1]) & (c['share_ratio'][i]<c['share_ratio'][i-1]))
        else:
            mask &= before if name=='holdSpreadStay' else ~before
        return c['codes'][replay.candidates(c['location'],mask)[:3]].tolist()
    if name in RESILIENT[4:]:
        group=c['industry'][i-1]
        prior=c['strength'][i-1]
        peers=replay.peer_mean(group,prior)
        mask=(c['tradeable'] & (c['liquid'][i]>=3e8) & (flow>0) & (c['sector_net'][i-1]>0)
              & (peers<0) & (prior>peers) & (prior<=0) & (c['sector_up']>.5)
              & (low<prev) & (c['strength'][i]>=0) & (c['strength'][i]<.02)
              & (c['location']>=.65) & (c['vwap'][i]>0) & (c['close'][i]>c['vwap'][i])
              & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1))
        if name=='holdResistWide':
            mask &= peer_support(group,flow)
        if name=='holdResistLow':
            mask &= (low>c['low'][i-1]*c['adj'][i-1]) & (c['share_ratio'][i]<c['share_ratio'][i-1])
        return c['codes'][replay.candidates(prior-peers,mask)[:3]].tolist()
    mask=(c['tradeable'] & (c['liquid'][i]>=3e8) & (flow>0) & (c['sector_net'][i-1]>0)
          & peer_support(c['industry'][i-1],flow) & (c['sector_up']>.5)
          & (low<=.99*prev) & (c['location']>=.65) & (c['strength'][i]<.02)
          & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1)
          & (c['vwap'][i]>0) & (c['close'][i]>c['vwap'][i]))
    if name in GAP_SIGNAL[4:]:
        if i<20 or not mask.any():
            return []
        gaps=c['gap'][i-19:i+1,mask]
        ok=np.isfinite(gaps).all(axis=0)
        if name!='holdGapDrift':
            ok &= (gaps<=-.01).sum(axis=0)<=2
        if name!='holdGapTail':
            ok &= (gaps>0).sum(axis=0)>=10
            ok &= gaps.sum(axis=0)>0
        mask[mask]=ok
    elif name=='holdLead':
        mask &= (c['month'][i]>c['peer_return']) & (c['intraday'][i]>0)
    elif name=='holdRotation':
        mask &= (c['sector_net'][i-2]<=0) & (c['industry'][i-2]==c['industry'][i-1])
    elif name in FLOOR_SIGNAL[4:7]:
        mask &= ((low>=c['low'][i-1]*c['adj'][i-1]) & (c['close'][i]*c['adj'][i]>=prev)
                 & (c['intraday'][i]>0) & (c['share_ratio'][i]<c['share_ratio'][i-1]))
        if name=='holdPersist':
            mask &= (c['industry'][i-2]==c['industry'][i-1]) & (c['sector_net'][i-2]>0)
        elif name=='holdTurn':
            mask &= c['stock_net'][i-2]<=0
    return c['codes'][replay.candidates(c['liquid'][i],mask)[:3]].tolist()


def flow_queue(c,depth=3):
    i=c['i']
    # Separate daily research arm; no inference about news or minute flow.
    mask=(c['tradeable'] & (c['liquid'][i]>=3e8) & (c['industry'][i-1]>0)
          & (c['sector_net'][i-1]>0) & (c['stock_net'][i-1]>0) & (c['sector_up']>.5)
          & (c['strength'][i]<0) & (c['strength'][i]>-.04) & (c['location']>=.65)
          & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1)
          & (c['vwap'][i]>0) & (c['close'][i]>c['vwap'][i]))
    # The execution ranker caps orders at four; the watch list is not an order.
    scores=c['liquid'][i]
    ids=np.flatnonzero(mask & np.isfinite(scores))
    return c['codes'][ids[np.argsort(-scores[ids],kind='stable')[:depth]]].tolist()


def recovered_queue(c,previous,shallow=False,renewed=False):
    i=c['i']
    recovered=[]
    for code,j in zip(previous,c['codes'].get_indexer(previous)):
        if j<0 or not c['tradeable'][j]:
            continue
        if (c['low'][i,j]*c['adj'][i,j]<=(.99 if shallow else .97)*c['close'][i-1,j]*c['adj'][i-1,j]
                and c['close'][i,j]>c['vwap'][i,j]>0 and c['location'][j]>=.6
                and 0<c['share_ratio'][i,j]<1 and ((shallow and not renewed) or
                (c['sector_net'][i-1,j]>0 and c['stock_net'][i-1,j]>0))):
            recovered.append(code)
    return recovered


def edge_order(c,name):
    i=c['i']
    mask=(c['tradeable'] & (c['industry'][i-1]>0) & (c['liquid'][i]>=3e8)
          & (c['strength'][i-1]<-.02) & (c['strength'][i]<.02) & (c['strength'][i]>-.03)
          & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1) & (c['location']>=.65)
          & (c['vwap'][i]>0) & (c['close'][i]>c['vwap'][i]) & (c['residual'][i]>0)
          & (c['sector_net'][i-1]>0) & np.isfinite(c['stock_net'][i-1]))
    sector=(c['sector_up']>.5) & (c['stock_net'][i-1]>0) & (c['low'][i]>=c['low'][i-1])
    wash=(min(c['advance'][i-3:i])<.2) & (c['rising']>c['advance'][i-1]) & (c['intraday'][i]>0)
    if name=='queue':
        return c['codes'][replay.candidates(c['liquid'][i],mask & (sector|wash))[:3]].tolist()
    if name in WASH_SPREAD[3:]:
        if name=='spreadBreadth':
            wash |= ((c['advance'][i-1]<.35) & (c['rising']>.5) & sector & (c['intraday'][i]>0))
        return spread_orders(c,name,mask & wash)
    mask &= sector if name=='edgeSector' else wash if name=='edgeWash' else sector|wash
    return c['codes'][replay.candidates(c['liquid'][i],mask)[:1]].tolist()


def signal_entry(c,signal):
    i=c['i']
    if i<3:
        return []
    net=c['stock_net'][i-3:i]
    stock=c['strength'][i]
    mask=(c['tradeable'] & (c['liquid'][i]>=3e8) & (c['industry'][i-1]>0)
          & (stock>-.05) & (stock<.015) & (c['location']>=.6)
          & (c['close'][i]>c['vwap'][i]) & (c['vwap'][i]>0)
          & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1.5)
          & np.isfinite(net).all(axis=0) & (c['sector_net'][i-1]>0))
    if signal in BREADTH_ENTRY[2:]:
        mask &= (c['intraday'][i]>0) & (c['residual'][i]>0) & (c['share_ratio'][i]<1)
        if signal.endswith('Reset'):
            mask &= (min(c['advance'][i-3:i])<.25) & (c['rising']>c['advance'][i-1]) & (c['fast'][i]<-.03)
        elif signal.endswith('Shelter'):
            mask &= (c['rising']<.4) & (c['sector_up']>.55) & (net[-1]>0)
        else:
            lows=c['low'][i-2:i+1]*c['adj'][i-2:i+1]
            mask &= (lows[2]>lows[1]) & (lows[1]<=lows[0]) & (net.sum(axis=0)>0) & (c['strength'][i-1]<-.02)
    elif signal.endswith('Stage'):
        mask &= ((net>0).sum(axis=0)>=2) & (net.sum(axis=0)>0) & (c['fast'][i]<-.03)
    elif signal.endswith('Spring'):
        floor=np.min(c['low'][i-3:i]*c['adj'][i-3:i],axis=0)
        mask &= ((c['low'][i]*c['adj'][i]<floor) & (c['close'][i]*c['adj'][i]>floor)
                 & (c['intraday'][i]>0) & (net[-1]>0))
    else:
        mask &= ((c['sector_up']>.6) & (stock<0) & (c['month'][i]>c['peer_return'])
                 & (net[-1]>0) & (c['share_ratio'][i]<1))
    return c['codes'][replay.candidates(c['liquid'][i],mask)[:1]].tolist()


def support_order(c,name):
    # Freeze a single fallback after the close, before seeing the next opening.
    i=c['i']
    if name in WASH_HOLD[3:]:
        name='edgeWash'
    if name in RECLAIM_EDGE[2:]+WASH_SPREAD[3:]:
        prior=support_order(c,'gapRepair')
        if prior or c['primary'].any() or name in ('edgeHold','edgeFade','edgePair'):
            return prior
        return edge_order(c,name)
    if name in SHOCK_BOOK[2:]:
        name='gapRepair'
    if name in REBOUND_EXIT[3:]:
        name='baseTurn'
    if name in BASE_BUILD[2:]+GAP_SUPPORT[2:]:
        if c['primary'].any():
            return []
        return support_order(c,'relCost') or base_order(c,name)
    if name not in SUPPORT[3:]+RELATIVE[2:] or c['primary'].any():
        return []
    mask=(c['tradeable'] & (c['strength'][i]<0) & (c['strength'][i]>-.06)
          & (c['location']>=.6) & (c['liquid'][i]>=3e8)
          & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1)
          & (c['sector_net'][i-1]>0) & np.isfinite(c['stock_net'][i-1])
          & (c['close'][i]>=c['vwap'][i]) & (c['vwap'][i]>0))
    if name in RELATIVE[2:]:
        mask &= c['residual'][i]>0
    else:
        mask &= c['stock_net'][i-1]>0
    if name=='relFloor':
        mask &= c['low'][i]>=c['low'][i-1]
    elif name in ('addCost','relCost'):
        mask &= c['support_reclaim']
    elif name in ('addTurn','relTurn'):
        mask &= c['reversal']
    elif name in ('addPanic','relShock'):
        mask &= min(c['advance'][i-3:i])<.2
    elif name in ('addRelative','relBroad'):
        mask &= (c['residual'][i]>0) & (c['sector_up']>.5)
    else:
        mask &= (c['share_ratio'][i-1]>1.5) & (c['low'][i]>=c['low'][i-1])
    return c['codes'][replay.candidates(c['liquid'][i],mask)[:1]].tolist()


def event_entry(a,c,event):
    from cycle_account import fee, limit
    if a.orders or a.book or not a.daily or a.nav<.95*a.peak:
        return 'occupied_or_guarded'
    code,day=event['code'],c['day_str']
    c['add_bars']([code])
    if event['date']!=day or code not in c['bars']:
        return 'missing'
    _,_,adj,prev,st,high,low=c['bars'][code]
    price=event['price']
    if not (st==0 and adj>0 and prev>0 and low<=price<=high and
            abs(price-prev/adj)<prev/adj*limit(code,day)-.005):
        return 'blocked'
    bid=np.floor(event['limit']*100+.0001)/100
    if not (0<price*(1+a.slip)<bid-.005):
        return 'not_crossed'
    # Reserve before the bar, require participation below 1%, charge full limit.
    qty=int(min(a.cash,.2*a.nav)/bid/100)*100
    if qty<(200 if code.startswith('688') else 100) or qty>event['shares']*.01:
        return 'size'
    cost=float(qty*bid+fee(qty*bid,False,day,code,qty))
    if cost>a.cash:
        return 'cash'
    a.cash-=cost
    a.book[code]=(len(a.daily),cost,qty/adj,qty*float(bid),day,day)
    return 'filled'


def reconfirm(hit,retest):
    signal=hit['signal']
    path=hit['path']
    last=dict(end=signal['end'],price=signal['price'],net=signal['finalNet'],avg=signal['avg'])
    dip=None
    for i,b in enumerate(path[:15]):
        if b['end']!=last['end']+1 or b['shares']<=0 or b['net']<=0 or b['price']<signal['bid']:
            return None
        if retest and dip is None and b['price']<last['price']:
            if not i or b['shares']>=last['shares']:
                return None
            dip=i
        if (not retest and i==1) or (dip is not None and i==dip+2):
            base=path[i-2] if i>=2 else dict(net=signal['finalNet'],price=signal['price'])
            if not (b['net']>last['net']>base['net'] and b['net']>signal['finalNet']
                    and last['price']>=last['avg'] and b['price']>=b['avg']
                    and last['price']<=b['price']<=hit['prev']):
                return None
            if retest and not (b['price']>=path[dip-1]['price'] and last['price']>base['price']
                               and b['shares']+last['shares']>2*base['shares']):
                return None
            # Freeze the signal before examining any subsequent execution bars.
            limits=[]
            for j in range(i+2,min(i+6,len(path))):
                prev=path[j-1]
                if path[j]['end']!=b['end']+j-i or prev['end']!=path[j]['end']-1:
                    break
                limits.append(dict(end=path[j]['end'],price=path[j]['price'],shares=path[j]['shares'],
                                   net=prev['net'],prior=path[j-2]['net'],above=prev['price']>=prev['avg']))
            return dict(code=hit['code'],signal=dict(end=b['end'],price=min(signal['price'],b['price'])),limits=limits)
        last=b
    return None


def overnight_safe(c,code):
    i=c['i']
    j=c['codes'].get_indexer([code])[0]
    if j<0 or i<20:
        return False
    gaps=c['gap'][i-20:i,j]
    return np.isfinite(gaps).all() and (gaps<=-.01).sum()<=2


def sliced_entry(a,c,hit,guard):
    from cycle_account import fee,limit
    if a.orders or a.book or not a.daily or a.nav<.95*a.peak:
        return 'occupied_or_guarded',[]
    code,day=hit['code'],c['day_str']
    c['add_bars']([code])
    if code not in c['bars']:
        return 'missing',[]
    _,_,adj,prev,st,high,low=c['bars'][code]
    bid=round(hit['signal']['price'],2)
    if not (not st and adj>0 and prev>0 and 0<low<=bid<=high and
            abs(bid-prev/adj)<prev/adj*limit(code,day)-.005):
        return 'blocked',[]
    start=hit['signal']['end']
    bars=hit['limits']
    ticks=[b['end'] for b in bars]
    if ticks!=sorted(set(ticks)) or any(not 2<=t-start<=5 or not (t<=690 or 781<=t<897) for t in ticks):
        return 'bad_tape',[]
    minimum=200 if code.startswith('688') else 100
    target=int(min(a.cash,.2*a.nav)/bid/100)*100
    child=max(minimum,((target+199)//200)*100)
    units=cost=0
    fills=[]
    for b in bars:
        # Decide on the preceding completed minute, then match against this minute.
        if guard and not (b['net']>0 and b['net']>=b['prior'] and b['above']):
            break
        order=min(child,target-units)
        if order<minimum:
            break
        if not (low<=b['price']<=high and b['price']*(1+a.slip)<bid-.005):
            continue
        qty=min(order,int(b['shares']//10000)*100)
        if qty<minimum:
            continue
        charge=fee(qty*bid,False,day,code,qty)
        if cost+qty*bid+charge>a.cash:
            break
        cost+=qty*bid+charge
        units+=qty
        fills.append(dict(minute=b['end'],qty=qty,bid=bid,fee=charge,target=target,volume=b['shares']))
    if not fills:
        return 'unfilled',[]
    a.cash-=cost
    a.book[code]=(len(a.daily),cost,units/adj,units*bid,day,day)
    return ('filled' if units==target else 'partial'),fills


class Challenger(ProductionPublisher):
    def short_rank(self,c,gaps):
        ids,ranked=super().short_rank(c,gaps)
        if TRIALS in OPEN_TRIALS:
            self.next_orders=c['codes'][ids].tolist()
        return ids,ranked

    def step(self, c):
        if TRIALS in OPEN_TRIALS:
            if getattr(self,'empty_signal',False):
                bids = launch_orders(c,self.name)
                extra = peer_bid(c,self.name in ('peerDry','shockDry')) if (
                    TRIALS==SHOCK_BOOK and self.name in SHOCK_BOOK[4:] and not bids and not self.fallback) else {}
                for a in self.accounts.values():
                    if extra and a.daily and not a.orders and not a.book and a.nav>=.95*a.peak:
                        a.orders=list(extra)
                        a.order_bids=extra.copy()
                        a.day_limit=True
                        continue
                    if (TRIALS in FALLBACK_TRIALS and not bids and a.daily and not a.orders and not a.book
                            and self.fallback and a.nav>=.95*a.peak):
                        a.orders=self.fallback.copy()
                        a.order_bids=dict.fromkeys(a.orders,self.fallback_bid)
                        if self.spread:
                            a.order_bids=self.spread.copy()
                            a.order_weights=dict.fromkeys(a.orders,.2/len(a.orders))
                        a.day_limit=True
                        continue
                    if not a.daily or a.orders or not bids:
                        continue
                    a.orders = [code for code in bids if code not in a.book][:max(0,4-len(a.book))]
                    a.order_bids = bids.copy()
                    if self.name in ('shockReserve','pairHalf'):
                        a.order_weights = dict.fromkeys(a.orders,.1)
                    a.day_limit = True
            if TRIALS==EVENTS and self.event_mode:
                for key,a in self.accounts.items():
                    if self.event_mode=='eventOnly':
                        a.orders=[]
                    event=self.events.get(c['day_str'])
                    if event:
                        state=event_entry(a,c,event)
                        self.decisions.append(dict(account=key,state=state,**event))
            if TRIALS in QUEUES:
                pending={}
                if getattr(self,'choices',None):
                    for key,a in self.accounts.items():
                        if not a.daily:
                            continue
                        opening=bool(a.orders and not a.day_limit)
                        variant='holdTest' if self.signal=='holdWaitTight' and self.delayed else self.signal
                        if TRIALS in REST_TRIALS and not getattr(self,'delayed',False):
                            variant='holdQueue'
                        peer=getattr(self,'peer',False)
                        if peer and variant=='holdMinute':
                            event=self.events.get(c['day_str'])
                            state=event_entry(a,c,event) if event and event['code'] in self.choices else 'no_confirmation'
                            self.decisions.append(dict(day=c['day_str'],account=key,peer=True,state=state))
                            continue
                        if variant=='holdBidOpen' and (not peer or self.wide_first):
                            variant='holdResistWide'
                        state=queue_order(a,c,self.choices,variant,self.name)
                        row=dict(day=c['day_str'],account=key,primary=not self.empty_signal,state=state)
                        if peer:
                            row['peer']=True
                        self.decisions.append(row)
                        if state in self.choices:
                            row.update(bid=a.order_bids[state],opening=opening,held=len(a.book),delayed=getattr(self,'delayed',False),
                                       weight=a.order_weights.get(state,.2))
                            pending[key]=row
                            if variant=='holdScale' or variant in SIZED[4:]:
                                row['scale']=scale_position(a,c,state,row)
                if hasattr(self,'touch') and not getattr(self,'choices',None):
                    hit=self.touch.get((c['day_str'],self.touch_arm))
                    if hit:
                        for key,a in self.accounts.items():
                            if self.touch_arm=='holdRetouchRisk' and not overnight_safe(c,hit['code']):
                                self.decisions.append(dict(day=c['day_str'],account=key,state='overnight_risk',code=hit['code']))
                                continue
                            if self.touch_arm in PERSISTENCE[5:]:
                                state,fills=sliced_entry(a,c,hit,self.touch_arm!='holdSlices')
                                self.decisions.append(dict(day=c['day_str'],account=key,state=state,code=hit['code'],fills=fills))
                                continue
                            cross=hit['stress' if a.slip>.001 else 'normal']
                            state=event_entry(a,c,dict(code=hit['code'],date=c['day_str'],
                                limit=hit['signal']['price'],**cross)) if cross else 'no_cross'
                            self.decisions.append(dict(day=c['day_str'],account=key,state=state,code=hit['code']))
                self.choices=edge_order(c,'queue') if self.signal else []
                if TRIALS in EVENT_QUEUES:
                    if self.signal in (*DELAYED[3:],*RECLAIMED[2:],*WATCH[3:],*PROBES,*PEER_ARMS):
                        free=not self.choices and not c['primary'].any()
                        self.delayed=False
                        if free and getattr(self,'watch',None):
                            renewed=self.signal in ('holdRenewFlow','holdRenewBoth')
                            self.choices=recovered_queue(c,self.watch,TRIALS in REST_TRIALS,renewed)
                            self.delayed=bool(self.choices)
                        depth=10 if self.signal in WATCH[4:] else 3
                        self.watch=flow_queue(c,depth) if free or self.signal in WATCH[3:]+PROBES+PEER_ARMS else []
                        self.peer=False
                        if self.signal in PEER_ARMS and free and not self.choices:
                            rule='holdFloor' if TRIALS==FLOOR_SIGNAL and self.signal=='holdMinute' else self.signal
                            if rule=='holdBidOpen':
                                self.wide_first=bool(peer_signal(c,'holdResistWide'))
                            if rule in WALK[5:]:
                                self.choices=walk_signal(c,self.walk_rule if rule=='annualWalk' else rule)
                            else:
                                self.choices=peer_signal(c,rule)
                            self.peer=self.delayed=bool(self.choices)
                    if self.signal in ('holdFlow','holdBoth') and not self.choices and not c['primary'].any():
                        self.choices=flow_queue(c)
                    event=self.events.get(c['day_str'])
                    if event and (self.signal in ('holdEvent','holdBoth','holdWaitBoth','holdRestBoth','holdRenewBoth')
                                  or getattr(self,'graded',False)):
                        for key,a in self.accounts.items():
                            state=event_entry(a,c,event)
                            self.decisions.append(dict(account=key,state=state,**event))
            self.empty_signal = not c['primary'].any()
            if TRIALS in FALLBACK_TRIALS:
                self.fallback=support_order(c,self.name)
                if TRIALS in (SIGNAL_ENTRY,BREADTH_ENTRY) and self.signal and self.empty_signal and not self.fallback:
                    self.fallback=signal_entry(c,self.signal)
                self.spread={}
                self.fallback_bid=.98
                if self.fallback and self.name in WASH_SPREAD[3:]:
                    if not support_order(c,'gapRepair'):
                        self.spread={code:spread_bid(c,self.name,c['codes'].get_loc(code)) for code in self.fallback}
                    elif not support_order(c,'relCost'):
                        self.fallback_bid=.97
                if self.fallback and self.name in GAP_SUPPORT[1:]+SHOCK_BOOK[2:]+RECLAIM_EDGE[2:]+WASH_HOLD[3:]+('turnVol',) and not support_order(c,'relCost'):
                    sigma=c['vol'][c['i'],c['codes'].get_loc(self.fallback[0])]
                    self.fallback_bid=.97 if self.name!='turnVol' else 1-min(.04,max(.02,sigma))
                    if self.name in WASH_HOLD[3:] and not support_order(c,'gapRepair'):
                        i,j=c['i'],c['codes'].get_loc(self.fallback[0])
                        self.fallback_bid=wash_bid(self.name,c['vwap'][i,j],c['close'][i,j])
            if TRIALS in (RETENTION,*LIFT_TRIALS):
                self.pending={k:a.resting or set() for k,a in self.accounts.items()}
            super().step(c)
            if TRIALS in QUEUES:
                for key,row in pending.items():
                    a=self.accounts[key]
                    code=row['state']
                    if code in a.book:
                        _,cost,_,mark,_,_=a.book[code]
                        row.update(result='fill',intraday=float(mark/cost-1))
                    elif code in c['bars']:
                        op,_,adj,prev,_,_,lo=c['bars'][code][:7]
                        limit=int(prev/adj*row['bid']*100+.0001)/100
                        missed=op*(1+a.slip)>limit and lo*(1+a.slip)>=limit-.005
                        row['result']='untouched' if missed else 'other'
                    else:
                        row['result']='missing'
            return
        if TRIALS in (ABSORB,RISK) or (TRIALS == SIZING and self.name != 'sectorReset'):
            self.extra = not c['primary'].any()
            if self.extra:
                i = c['i']
                vwap, volume = c['vwap'][i], c['share_ratio'][i]
                prev_volume = c['share_ratio'][i-1]
                rebound = (min(c['advance'][i-3:i]) < .2 and c['rising'] > c['advance'][i-1])
                # The stock closes back above actual average cost after testing below it.
                mask = (c['tradeable'] & (c['low'][i] <= .99*vwap) & (c['close'][i] > vwap)
                        & (c['location'] >= .7) & (c['strength'][i] < .02)
                        & (volume > 0) & (volume <= 1.5) & c['leading'] & (c['sector_up'] > .5))
                if self.name == 'vwapTurn':
                    mask &= (prev_volume >= 1.5) & (volume < 1) & (c['strength'][i-1] < -.02)
                else:
                    mask &= rebound
                if self.name == 'vwapFlow':
                    mask &= c['buying']
                if self.name == 'vwapDry':
                    mask &= (volume < 1) & (volume < prev_volume)
                if self.name.endswith('Test'):
                    mask &= (c['low'][i] <= c['vwap'][i-1]) & (c['close'][i] >= c['vwap'][i-1])
                if self.name == 'relativeTest' or TRIALS == RISK:
                    mask &= c['residual'][i] > 0
                if self.name == 'pressureTest':
                    mask &= (volume < prev_volume) & (c['intraday'][i]>0)
                c = dict(c,primary=mask)
            return super().step(c)
        if TRIALS in (RESET,SIZING):
            self.extra = not c['primary'].any()
            if self.extra:
                i = c['i']
                # Restrict the recovery to a prior market washout, not a generic rising day.
                mask = (c['tradeable'] & (min(c['advance'][i-3:i]) < .2)
                        & (c['rising'] > c['advance'][i-1]) & (c['low'][i] <= c['op'][i]*.99)
                        & (c['intraday'][i] > 0) & (c['location'] >= .7)
                        & (c['ratio'][i] > 0) & (c['ratio'][i] <= 1.5)
                        & (c['strength'][i] < .02))
                if self.name == 'dualReset':
                    mask &= c['paired_flow']
                if self.name == 'lowVolReset':
                    mask &= (c['ratio'][i] < 1) & (c['vol'][i]<.03)
                if self.name == 'sectorReset':
                    mask &= c['leading'] & (c['sector_up'] > .5)
                if self.name == 'costReset':
                    mask &= (abs(c['distance'][i]) < .03) & c['buying']
                c = dict(c,primary=mask)
            return super().step(c)
        if TRIALS == RECLAIM:
            self.extra = not c['primary'].any()
            if self.extra:
                i = c['i']
                # Completed signal-day recovery only; never trade its own low.
                mask = (c['tradeable'] & (c['low'][i] <= c['op'][i]*.985)
                        & (c['intraday'][i] > 0) & (c['location'] >= .7)
                        & (c['ratio'][i] > 0) & (c['ratio'][i] <= 2)
                        & (c['strength'][i] < .04))
                if self.name == 'wickFlow':
                    mask &= c['paired_flow']
                if self.name == 'wickDry':
                    mask &= (c['ratio'][i] < 1) & c['buying']
                if self.name == 'wickExpand':
                    mask &= (c['ratio'][i] >= 1.2) & c['paired_flow']
                if self.name == 'wickSector':
                    mask &= c['leading'] & (c['sector_up'] > .6) & (c['month'][i] > c['peer_return'])
                if self.name == 'wickSupport':
                    mask &= (c['distance'][i] > 0) & (c['distance'][i] <= .03) & c['buying']
                c = dict(c,primary=mask)
            return super().step(c)
        self.extra = self.name not in MANAGED + RETEST + RECOVERY and not c['primary'].any() and not self.name.startswith('rest')
        if self.extra:
            i = c['i']
            if self.name == 'reclaim':
                mask = c['support_reclaim'] & (c['ratio'][i] < 1)
            elif self.name == 'rotation':
                mask = c['quiet_leader'] & (c['stock_net'][i-1] > 0) & (c['sector_net'][i-1] > 0)
            else:
                mask = c['dip'] & (c['location'] > .6) & (c['ratio'][i] < .9) & (c['rising'] > .5)
            c = dict(c, primary=mask)
        super().step(c)

    def configure(self, c, a, w):
        super().configure(c, a, w)
        if TRIALS in OPEN_TRIALS:
            if TRIALS == HARVEST:
                i=c['i']
                for code,(_,cost,_,mark,_,entry) in a.book.items():
                    if entry==c['day_str']:
                        j=c['codes'].get_loc(code)
                        a.exit_targets[code]=harvest_target(self.name,a.exit_targets[code],mark/cost-1,
                            c['location'][j],c['ratio'][i,j],c['stock_net'][i-1,j],c['sector_net'][i-1,j])
            if TRIALS in (PAIR,TURN,HARVEST,TAIL) and a.day_limit:
                for code,(_,_,_,_,prior,entry) in a.book.items():
                    if entry==c['day_str']:
                        i,j=c['i'],c['codes'].get_loc(code)
                        self.attributes[w,prior,code]=dict(decision=entry,phase='after-open',
                            gap=float(c['gap'][i,j]),stockNet=float(c['stock_net'][i-1,j]),
                            sectorNet=float(c['sector_net'][i-1,j]))
            if TRIALS in (RETENTION,*LIFT_TRIALS):
                i=c['i']
                for code in self.pending.get(w+'-1-shallow',set()):
                    if code not in a.book or a.book[code][5]!=c['day_str']:
                        continue
                    op,_,adj,prev=c['bars'][code][:4]
                    if op*(1+a.slip)<=int(prev/adj*.99*100+.0001)/100:
                        continue
                    j=c['codes'].get_loc(code)
                    _,cost,_,mark,_,_=a.book[code]
                    avg=c['vwap'][i,j]
                    above=bool(c['close'][i,j]>=avg) if np.isfinite(avg) and avg>0 else None
                    rule='thinLift' if TRIALS in LIFT_TRIALS else self.name
                    a.exit_targets[code]=resting_exit(rule,a.exit_targets[code],mark/cost-1,c['location'][j],above)
            a.day_limit = False
            a.orders = self.next_orders.copy()
            if TRIALS == TAIL:
                tail_plan(self.name,c,a)
            if TRIALS in (CLUSTER,QUALITY,RETENTION,*LIFT_TRIALS):
                cluster_plan(self.name,c,a)
                if getattr(self,'pressure',None):
                    pressure_exit(self.pressure,c,a)
            return
        if TRIALS == RISK:
            if self.extra and self.name == 'pauseRiskTest' and a.nav < .98*a.peak:
                a.orders = []
            for code in a.orders:
                i,j = c['i'],c['codes'].get_loc(code)
                sigma, downside = c['vol'][i,j], c['downside'][i,j]
                if self.name == 'relativeTest' and w in ('stress','trailingstress'):
                    self.attributes[w,c['day_str'],code] = dict(extra=self.extra,nav=a.nav,peak=a.peak)
                if not self.extra:
                    continue
                if self.name == 'halfRiskTest':
                    a.order_weights[code] = .1
                elif self.name == 'volRiskTest':
                    a.order_weights[code] = replay.risk_weight(sigma)
                elif self.name == 'tailRiskTest':
                    a.order_weights[code] = .2 if downside < .5 else .1
                elif self.name == 'bidRiskTest':
                    a.order_bids[code] = replay.volatility_bid(sigma)
            return
        if TRIALS == SIZING:
            if self.extra and self.name in ('halfTest','splitTest'):
                weight = .1 if self.name == 'halfTest' else .2/max(1,len(a.orders))
                a.order_weights = dict.fromkeys(a.orders,weight)
            if self.name == 'sectorReset' and w in ('stress','trailingstress'):
                for code in a.orders:
                    self.attributes[w,c['day_str'],code] = dict(extra=self.extra)
            return
        if TRIALS == ABSORB:
            if self.name == 'vwapReset' and w in ('stress','trailingstress'):
                for code in a.orders:
                    i,j = c['i'],c['codes'].get_loc(code)
                    self.attributes[w,c['day_str'],code] = dict(extra=self.extra,
                        vwap=float(c['vwap'][i,j]) if self.extra else None,
                        volumeRatio=float(c['share_ratio'][i,j]) if self.extra else None)
            if self.extra and self.name == 'vwapLimit':
                for code in a.orders:
                    i,j = c['i'],c['codes'].get_loc(code)
                    a.order_bids[code] = min(.99,c['vwap'][i,j]/c['close'][i,j])
            return
        if TRIALS in (RECLAIM, RESET):
            return
        if TRIALS in (RETEST, RECOVERY):
            self.retest(c,a,w)
            return
        if self.name in MANAGED:
            # Only use account equity and marks known at this close.
            if self.name.startswith('cushion'):
                weight = .35 if a.nav >= a.peak * .99 else .15
                a.order_weights = dict.fromkeys(a.orders, weight)
            if self.name.startswith('brake'):
                weight = .4 if a.nav >= a.peak * .985 and c['risk'][c['day']] else .1
                a.order_weights = dict.fromkeys(a.orders, weight)
            for code, (_,cost,_,mark,_,entry) in a.book.items():
                if entry != c['day_str']:
                    continue
                gain = mark / cost - 1
                if self.name.lower().endswith('carry') and gain > .015:
                    a.exit_targets[code] = max(a.exit_targets[code], min(.05, gain))
                if self.name.lower().endswith('follow') and gain > .01:
                    a.exit_targets[code] = max(a.exit_targets[code], min(.06, gain + .01))
            return
        if self.extra:
            a.order_bids = dict.fromkeys(a.orders, .985)
        if not self.name.startswith('rest'):
            return
        a.day_limit = True
        a.resting = set()
        for code in a.orders:
            j = c['codes'].get_loc(code)
            if self.name == 'restQuiet' and not c['ratio'][c['i'], j] < 1:
                continue
            if self.name == 'restRepair' and not c['location'][j] > .6:
                continue
            if self.name == 'restFlow' and self.vote[j] != 1:
                continue
            a.order_bids[code] = .975 if self.name == 'restDeep' else .99
            a.resting.add(code)

    def retest(self,c,a,w):
        i, day = c['i'], c['day_str']
        a.day_limit, a.resting = True, set()
        for code,(_,cost,_,mark,signal,entry) in a.book.items():
            if entry != day:
                continue
            gain = mark/cost-1
            if self.name in RECOVERY and (signal,code) in a.rest_signals:
                if self.name.endswith('Open') and gain < (-.01 if self.name=='deepOpen' else 0):
                    a.exit_targets[code] = None
                if self.name == 'flowHold' and gain > .015:
                    a.exit_targets[code] = max(.015, min(.05, gain*.8))
            if self.name.endswith('Exit') and (signal,code) in a.rest_signals:
                if gain < 0 and c['location'][c['codes'].get_loc(code)] < .4:
                    a.exit_targets[code] = .005
            if self.name == 'restRepair' and w in ('stress','trailingstress'):
                self.attributes[w,signal,code].update(markPct=round(100*gain,4), target=a.exit_targets[code])
        a.rest_signals = set()
        for code in a.orders:
            j = c['codes'].get_loc(code)
            location, ratio = c['location'][j], c['ratio'][i,j]
            flow, risk = int(self.vote[j]), bool(c['risk'][c['day']])
            if self.name == 'restRepair' and w in ('stress','trailingstress'):
                self.attributes[w,day,code] = dict(location=float(location),ratio=float(ratio),flow=flow,risk=risk)
            if not location > .6:
                continue
            if self.name.startswith('flow') and flow!=1:
                continue
            if self.name.startswith('flowSolo') and a.resting:
                continue
            if self.name.startswith('confirm') and flow != 1:
                continue
            if self.name == 'dry' and not (ratio < 1 and risk):
                continue
            if self.name == 'guarded' and not (risk and flow >= 0 and location > .75):
                continue
            if self.name.startswith('support'):
                distance = c['distance'][i,j]
                if not (0 < distance <= .05 and flow >= 0):
                    continue
                a.order_bids[code] = min(.99, 1/(1+distance))
            a.resting.add(code)
            a.rest_signals.add((day,code))


class Study(ProductionPublisher):
    def __init__(self, out):
        super().__init__(out)
        self.use_volume = TRIALS in (ABSORB,SIZING,RISK) or TRIALS in OPEN_TRIALS
        self.variants = {}
        if TRIALS==WALK:
            self.year=None
            self.news={}
            for row in read(out/'news.json')['rows']:
                stamp=datetime.fromtimestamp(max(row['east'],row['cninfo'])/1000,timezone.utc)
                if stamp.strftime('%Y-%m-%d %H:%M:%S')<row['date']+' 01:25:00':
                    self.news.setdefault(row['date'],set()).add(row['code'])
        self.legs = {}
        if TRIALS in (TOUCH_SIGNAL,SLICES,PERSISTENCE):
            touch={}
            eligible=read(out/'event-evidence.json').get('eligible',{})
            for file in sorted(out.glob('touch-*.json')):
                tape=read(file)
                hits=[r for r in tape['rows'] if r['signal']]
                # Select before testing penetration, never replace an unfilled order.
                for hit in sorted(hits,key=lambda h:(h['signal']['end'],h['code'])):
                    day=tape['summary']['date']
                    touch.setdefault((day,'holdTouch'+str(hit['maxDelay'])),hit)
                    if TRIALS in (SLICES,PERSISTENCE) and hit['maxDelay']==15:
                        for arm in SLICES[5:]:
                            if arm!='holdSlicesEvent' or hit['code'] in eligible.get(day,[]):
                                touch.setdefault((day,arm),hit)
                if TRIALS==PERSISTENCE:
                    day=tape['summary']['date']
                    for arm in PERSISTENCE[len(SLICES):]:
                        confirmed=[reconfirm(h,arm!='holdFlowStay') for h in hits if h['maxDelay']==15]
                        ordered=sorted(filter(None,confirmed),key=lambda h:(h['signal']['end'],h['code']))
                        if ordered:
                            touch[day,arm]=ordered[0]
        if TRIALS in (EVENTS,*EVENT_QUEUES):
            self.events=read(out/'event-evidence.json')['orders']
        for name in TRIALS:
            trial = Challenger(out)
            trial.attributes = {}
            trial.name = name
            if TRIALS in (SIGNAL_ENTRY,BREADTH_ENTRY,*QUEUES):
                trial.decisions=[]
                if TRIALS in EVENT_QUEUES:
                    trial.events=self.events
                trial.signal=name if name in TRIALS[2:] or name=='holdQueue' else None
                if TRIALS==PRESSURE and name in PRESSURE[5:]:
                    trial.pressure=name
                    trial.signal='holdResistWide'
                if TRIALS==DISLOCATION and name in DISLOCATION[5:]:
                    trial.pressure=name
                    trial.signal='holdBidNear' if name=='nearRepair' else 'holdResistWide'
                if TRIALS==GRADED and name in GRADED[5:]:
                    trial.graded=True
                    trial.signal='holdCarryFlow' if name=='holdGraded' else 'holdResistWide'
                if name in TOUCH_SIGNAL[4:]+PERSISTENCE[5:]:
                    trial.touch,trial.touch_arm,trial.signal=touch,name,'holdCarryFlow'
                if trial.signal:
                    trial.name='washFixed' if name.startswith('fixed') else 'washHold'
            if TRIALS==EVENTS:
                trial.event_mode=name if name in EVENTS[2:] else None
                trial.name='gapRepair' if name in ('gapRepair','eventGap') else 'relCost'
                trial.events=self.events
                trial.decisions=[]
            self.variants[name] = trial

    def freeze_year(self,year):
        scores={}
        for name in WALK[5:-1]:
            scores[name]={}
            for key in ('all-1-shallow','stress-1-shallow'):
                def closed(arm):
                    a=self.variants[arm].accounts.get(key)
                    return a.trades if a else []
                scores[name][key]=walk_score(closed('holdCarryFlow'),closed(name),year)
        ranks={k:min(v['score'] for v in rows.values()) for k,rows in scores.items()}
        selected=max(ranks,key=ranks.get) if max(ranks.values())>0 else None
        self.variants['annualWalk'].walk_rule=selected
        self.year=year
        with (self.output/'walk.jsonl').open('a') as f:
            print(json.dumps(dict(year=year,scores=scores,selected=selected),allow_nan=False),file=f)

    def step(self, c):
        super().step(c)
        if c['h'] == 1:
            if TRIALS==WALK:
                year=int(c['day_str'][:4])
                if year!=self.year:
                    self.freeze_year(year)
                c['announced']=self.news.get(c['day_str'])
            if TRIALS == TAIL and 'trailingstress-1-shallow' in self.accounts:
                a=self.accounts['trailingstress-1-shallow']
                for code,(_,cost,units,mark,signal,entry) in a.book.items():
                    if entry==c['day_str']:
                        j=c['codes'].get_loc(code)
                        self.legs[signal,code]=dict(code=code,signal=signal,entry=entry,cost=cost,units=units,
                            mark=mark,location=float(c['location'][j]))
                for code,signal,entry,day,age,ret in reversed(a.trades):
                    if day!=c['day_str']:
                        break
                    row=self.legs[signal,code]
                    op,_,adj=c['bars'][code][:3]
                    opened=op*adj*row['units']
                    mark,cost=row['mark'],row['cost']
                    row.update(exit=day,age=age,net=ret,intraday=mark/cost-1,
                               gap=(opened-mark)/cost,remaining=1+ret-opened/cost)
            for trial in self.variants.values():
                trial.step(c)
                if TRIALS in (QUALITY,RETENTION,*LIFT_TRIALS):
                    for window,a in trial.accounts.items():
                        for code,(_,cost,units,mark,signal,entry) in a.book.items():
                            if entry==c['day_str']:
                                trial.attributes[window,signal,code]=dict(cost=cost,units=units,mark=mark)
                        for code,signal,entry,day,age,ret in reversed(a.trades):
                            if day!=c['day_str']:
                                break
                            row=trial.attributes[window,signal,code]
                            op,_,adj=c['bars'][code][:3]
                            opened=op*adj*row['units']
                            row.update(intraday=row['mark']/row['cost']-1,gap=(opened-row['mark'])/row['cost'],
                                       remaining=1+ret-opened/row['cost'])

    def finish(self, reference):
        stats = {k:a.stats() for k,a in self.accounts.items()}
        if json.loads(json.dumps(stats)) != reference['stats']:
            raise ValueError('Production control mismatch')
        base = {w:stats[w+'-1-shallow'] for w in WINDOWS}
        result = {'shallow':base}
        for name, trial in self.variants.items():
            rows = {w:trial.accounts[w+'-1-shallow'].stats() for w in WINDOWS}
            rows['failed'] = {w:failures(base[w], rows[w]) for w in WINDOWS}
            result[name] = rows
        (self.output/'stats.json').write_text(json.dumps(result, allow_nan=False, indent=2))
        if TRIALS in QUEUES:
            (self.output/'queue.json').write_text(json.dumps({k:v.decisions for k,v in self.variants.items()},allow_nan=False))
        if TRIALS==EVENTS:
            (self.output/'event-decisions.json').write_text(json.dumps(
                {k:v.decisions for k,v in self.variants.items()},indent=2))
        if TRIALS in (QUALITY,RETENTION,*LIFT_TRIALS):
            for w in WINDOWS:
                key=w+'-1-shallow'
                rows=[dict(model=name,code=code,signal=s,entry=e,exit=x,age=t,net=r,
                           **({} if trial is self else trial.attributes[key,s,code]))
                      for name,trial in [('shallow',self),*self.variants.items()]
                      for code,s,e,x,t,r in trial.accounts[key].trades]
                (self.output/(w+'-fills.json')).write_text(json.dumps(rows,allow_nan=False,default=float))
        if TRIALS == TAIL:
            (self.output/'legs.json').write_text(json.dumps(list(self.legs.values()),allow_nan=False,indent=2))
        if TRIALS in (RETEST,RESET,ABSORB,SIZING,RISK,PAIR,TURN,HARVEST):
            trial = self.variants[{RETEST:'restRepair',RESET:'sectorReset',ABSORB:'vwapReset',SIZING:'sectorReset',RISK:'relativeTest',PAIR:'shockPair',TURN:'pairDeep',HARVEST:'twoSided'}[TRIALS]]
            for w in ('stress','trailingstress'):
                key = w+'-1-shallow'
                def closed(a):
                    return {(s,code):dict(entry=e,exit=x,age=t,netPct=round(100*r,5))
                            for code,s,e,x,t,r in a.trades}
                old,new = closed(self.accounts[key]),closed(trial.accounts[key])
                rows = [dict(signal=s,code=k,base=old.get((s,k)),repair=new.get((s,k)),
                             factors=trial.attributes.get((w,s,k))) for s,k in sorted(old.keys()|new.keys())]
                (self.output/(w+'-paired.json')).write_text(json.dumps(rows,allow_nan=False,indent=2))


if __name__ == '__main__':
    if '--annual-walk' in sys.argv:
        TRIALS=WALK
    elif '--dislocation' in sys.argv:
        TRIALS=DISLOCATION
    elif '--pressure' in sys.argv:
        TRIALS=PRESSURE
    elif '--calm-bid' in sys.argv:
        TRIALS=CALM_BID
    elif '--bid-floor' in sys.argv:
        TRIALS=SHELTER
    elif '--repair-lead' in sys.argv:
        TRIALS=REPAIR
    elif '--graded' in sys.argv:
        TRIALS=GRADED
    elif '--settled' in sys.argv:
        TRIALS=SETTLED
    elif '--diffusion' in sys.argv:
        TRIALS=DIFFUSION
    elif '--trend-reset' in sys.argv:
        TRIALS=TREND_RESET
    elif '--defensive-3' in sys.argv:
        TRIALS=DEFENSIVE
    elif '--resilient' in sys.argv:
        TRIALS=RESILIENT
    elif '--persistence' in sys.argv:
        TRIALS=PERSISTENCE
    elif '--slices' in sys.argv or '--swing-slices' in sys.argv:
        TRIALS=SLICES
    elif '--touch-signal' in sys.argv:
        TRIALS=TOUCH_SIGNAL
    elif '--gap-signal' in sys.argv:
        TRIALS=GAP_SIGNAL
    elif '--floor-signal' in sys.argv:
        TRIALS=FLOOR_SIGNAL
    if '--peer-signal' in sys.argv:
        TRIALS=PEER_SIGNAL
    if '--sized-probe' in sys.argv:
        TRIALS=SIZED
    if '--staged' in sys.argv:
        TRIALS=STAGED
    if '--watch-flow' in sys.argv:
        TRIALS=WATCH
    if '--reclaimed' in sys.argv:
        TRIALS=RECLAIMED
    if '--delayed' in sys.argv:
        TRIALS=DELAYED
    if '--catalyst' in sys.argv:
        TRIALS=CATALYST
    if '--reserve-entry' in sys.argv:
        TRIALS=RESERVE_ENTRY
    if '--queue-entry' in sys.argv:
        TRIALS=QUEUE_ENTRY
    if '--breadth-entry' in sys.argv:
        TRIALS=BREADTH_ENTRY
    if '--signal-entry' in sys.argv:
        TRIALS=SIGNAL_ENTRY
    if '--wash-spread' in sys.argv:
        TRIALS=WASH_SPREAD
    if '--wash-hold' in sys.argv:
        TRIALS=WASH_HOLD
    if '--reclaim-edge' in sys.argv:
        TRIALS=RECLAIM_EDGE
    if '--events' in sys.argv:
        TRIALS=EVENTS
    if '--shock-book' in sys.argv:
        TRIALS = SHOCK_BOOK
    if '--gap-support' in sys.argv:
        TRIALS = GAP_SUPPORT
    if '--rebound-exit' in sys.argv:
        TRIALS = REBOUND_EXIT
    if '--base-build' in sys.argv:
        TRIALS = BASE_BUILD
    if '--relative' in sys.argv:
        TRIALS = RELATIVE
    if '--retest-cost' in sys.argv:
        TRIALS = RETEST_COST
    if '--capacity' in sys.argv:
        TRIALS = CAPACITY
    if '--support' in sys.argv:
        TRIALS = SUPPORT
    if '--defense' in sys.argv:
        TRIALS = DEFENSE
    if '--reentry' in sys.argv:
        TRIALS = REENTRY
    if '--stability' in sys.argv:
        TRIALS = STABILITY
    if '--retention' in sys.argv:
        TRIALS = RETENTION
    if '--quality' in sys.argv:
        TRIALS = QUALITY
    if '--cluster' in sys.argv:
        TRIALS = CLUSTER
    if '--tail' in sys.argv:
        TRIALS = TAIL
    if '--harvest' in sys.argv:
        TRIALS = HARVEST
    if '--turn' in sys.argv:
        TRIALS = TURN
    if '--pair' in sys.argv:
        TRIALS = PAIR
    if '--open-risk' in sys.argv:
        TRIALS = OPEN_RISK
    if '--launch' in sys.argv:
        TRIALS = LAUNCH
    if '--risk' in sys.argv:
        TRIALS = RISK
    if '--sizing' in sys.argv:
        TRIALS = SIZING
    if '--absorb' in sys.argv:
        TRIALS = ABSORB
    if '--reset' in sys.argv:
        TRIALS = RESET
    if '--reclaim' in sys.argv:
        TRIALS = RECLAIM
    if '--recovery' in sys.argv:
        TRIALS = RECOVERY
    if '--retest' in sys.argv:
        TRIALS = RETEST
    if '--managed' in sys.argv:
        TRIALS = MANAGED
    if os.name == 'nt':
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1), 0x4000)
    reference = read(ROOT.parent/'cycle-signals.json')
    index = read(ROOT/'index.json')
    for path in sorted(ROOT.glob('????-??-??/snapshot.json')):
        row = read(path)['index']
        if index[-1][0] < row[0] <= reference['date']:
            index.append(row)
    out = OUT/('short-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ'))
    out.mkdir(parents=True)
    files = [Path(__file__), Path(replay.__file__), *[Path('scripts')/f for f in
             ['publish_cycles.py','cycle_account.py','cycle_overlay.py','cycle_factors.py','dip_study.py']]]
    if TRIALS==WALK:
        news=out/'news.json'
        news.write_bytes(Path(sys.argv[sys.argv.index('--annual-walk')+1]).read_bytes())
        files.append(news)
    if TRIALS in (EVENTS,*EVENT_QUEUES):
        import subprocess
        evidence=out/'event-evidence.json'
        source=sys.argv[sys.argv.index('--events')+1] if TRIALS==EVENTS else index[-1][0]
        args=['node','scripts/audit-overnight.js',source]
        if TRIALS==GRADED:
            args.append('--graded')
        evidence.write_bytes(subprocess.check_output(args))
        if TRIALS!=EVENTS and read(evidence)['asof']!=index[-1][0]:
            raise ValueError('event audit needs matching replay date')
        files.extend([evidence,Path('scripts/audit-overnight.js'),Path('lib/overnight-study.js'),Path('lib/intraday-watch.js')])
    if TRIALS in (TOUCH_SIGNAL,SLICES,PERSISTENCE):
        files.extend([Path('scripts/audit-touch.js'),Path('scripts/touch_tape.py'),Path('lib/overnight-study.js')])
        filename={SLICES:'slices',TOUCH_SIGNAL:'touch',PERSISTENCE:'persistence'}[TRIALS]+'-retrospective.json'
        if '--swing-slices' in sys.argv:
            if TRIALS!=SLICES:
                raise ValueError('incompatible signal experiment')
            filename='swing-retrospective.json'
        for src in sorted(Path('cache/overnight-history').glob('????-??-??/'+filename)):
            if src.parent.name<=index[-1][0]:
                if read(src)['summary']['date']!=src.parent.name:
                    raise ValueError('touch date mismatch')
                dst=out/('touch-'+src.parent.name+'.json')
                dst.write_bytes(src.read_bytes())
                files.append(dst)
        if not list(out.glob('touch-*.json')):
            raise ValueError('missing touch tape')
    lock = dict(trials=TRIALS, windows=WINDOWS, asof=index[-1][0], scripts={p.name:sha(p) for p in files},
                gate='Each window: net >= max(50, control), win >= max(70, control), no worse entries, entry days or drawdown.')
    if '--swing-slices' in sys.argv:
        lock['minuteSource']=filename
    if TRIALS in (STAGED,SIZED,PEER_SIGNAL,FLOOR_SIGNAL,GAP_SIGNAL,TOUCH_SIGNAL,SLICES,PERSISTENCE,RESILIENT,DEFENSIVE,TREND_RESET,DIFFUSION,SETTLED,GRADED,REPAIR,SHELTER,CALM_BID,PRESSURE,DISLOCATION,WALK):
        lock['additionalGate']='Compare against holdCarryFlow and holdQueue. Require two positive added years and positive added PnL after removing the best trade in each window.'
    elif TRIALS==WATCH:
        lock['additionalGate']='Each window vs holdQueue and holdRest: same constraints plus positive added PnL excluding best fill and at least two positive added years.'
    elif TRIALS in (RESERVE_ENTRY,*EVENT_QUEUES):
        lock['additionalGate']='Each window vs holdQueue and washHold: same constraints plus positive added PnL excluding best fill and at least two positive added years.'
    if TRIALS in (BREADTH_ENTRY,QUEUE_ENTRY):
        lock['additionalGate']='Compare hold/fixed with washHold/washFixed respectively: same constraints plus positive added PnL excluding best fill in every window; positive added PnL in at least two years.'
    (out/'lock.json').write_text(json.dumps(lock, indent=2))
    print(out, flush=True)
    study = Study(out)
    replay.run(study, extension=Overlay(study,index))
    study.finish(reference)
