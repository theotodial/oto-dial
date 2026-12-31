import ComparePage from './ComparePage';
import { getComparison } from './compareCatalog';
import { RINGCENTRAL } from './compareData';

export default function CompareRingCentral() {
  return <ComparePage data={getComparison('ringcentral') || RINGCENTRAL} />;
}
