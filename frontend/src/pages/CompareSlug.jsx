import { Navigate, useParams } from 'react-router-dom';
import ComparePage from './ComparePage';
import { COMPARISONS, getComparison } from './compareCatalog';

export default function CompareSlug() {
  const { slug } = useParams();
  const data = getComparison(slug);
  if (!data) return <Navigate to="/compare" replace />;
  const others = COMPARISONS.filter((c) => c.slug !== data.slug);
  return <ComparePage key={data.slug} data={data} others={others} />;
}
