import {
  activityStatusLabel,
  type ActivityTimelineStage,
  type ActivityTimelineStatus,
} from '../agent-activity/activity-timeline';

function statusModifier(status: ActivityTimelineStatus): string {
  switch (status) {
    case 'RUNNING':
      return 'agent-activity__item--running';
    case 'SUCCEEDED':
      return 'agent-activity__item--succeeded';
    case 'FAILED':
      return 'agent-activity__item--failed';
    case 'SKIPPED':
      return 'agent-activity__item--skipped';
    case 'PENDING':
    default:
      return 'agent-activity__item--pending';
  }
}

export function AgentActivityTimeline(props: {
  stages: ActivityTimelineStage[];
  emptyHint?: string;
}) {
  const { stages, emptyHint = 'Activity will appear as the workflow starts.' } = props;

  if (stages.length === 0) {
    return (
      <div className="agent-activity">
        <h3>Activity</h3>
        <p className="hint">{emptyHint}</p>
      </div>
    );
  }

  return (
    <div className="agent-activity">
      <h3>Activity</h3>
      <ol className="agent-activity__list">
        {stages.map((stage) => (
          <li
            key={stage.id}
            className={[
              'agent-activity__item',
              statusModifier(stage.status),
              stage.isCurrent ? 'agent-activity__item--current' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <div className="agent-activity__marker" aria-hidden="true" />
            <div className="agent-activity__body">
              <div className="agent-activity__header">
                <strong className="agent-activity__title">{stage.title}</strong>
                <span className="agent-activity__status">{activityStatusLabel(stage.status)}</span>
              </div>
              <p className="agent-activity__description">{stage.description}</p>
              {stage.error ? <p className="error agent-activity__error">{stage.error}</p> : null}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
