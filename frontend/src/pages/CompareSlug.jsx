import { Navigate, useParams } from 'react-router-dom';
import { canonicalPath } from '../lib/canonicalPath';
import ComparePage from './ComparePage';
import { COMPARISONS, getComparison } from './compareCatalog';
import VoiceComparePage from './VoiceComparePage';

export default function CompareSlug() {
  const { slug } = useParams();
  const data = getComparison(slug);
  if (!data) return <Navigate to="/compare/" replace />;
  const others = COMPARISONS.filter((c) => c.slug !== data.slug);
  if (data.product === 'voice') return <VoiceComparePage key={data.slug} data={data} />;
  return <ComparePage key={data.slug} data={data} others={others} />;
}
