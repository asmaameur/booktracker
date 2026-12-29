import { Flame } from 'lucide-react';
import { StatTile } from '../ui/Display';
import { plural } from '../../utils/format';

// Days in a row with reading, and what keeps the streak going.
export default function StreakTile({ streak }) {
  const { current, best, readToday } = streak;
  let note = `Best: ${plural(best, 'day')}`;
  if (!readToday) note = current > 0 ? 'Read today to keep it going' : 'Read today to start one';
  return <StatTile icon={Flame} label="Reading streak" value={plural(current, 'day')} note={note} />;
}
