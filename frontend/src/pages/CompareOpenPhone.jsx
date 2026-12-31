import ComparePage from './ComparePage';
import { getComparison } from './compareCatalog';
import { OPENPHONE } from './compareData';

export default function CompareOpenPhone() {
  return <ComparePage data={getComparison('openphone') || OPENPHONE} />;
}
