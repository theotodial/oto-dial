import PrefetchLink from '../PrefetchLink';
import { billingPlanUrl } from '../../utils/billingPlanLink';
import logo from '../../assets/otodial-logo.png';

function NewFooter() {
  return (
    <footer className="bg-gray-900 text-white">
      <div className="max-w-7xl mx-auto px-4 py-16">
        <div className="grid md:grid-cols-4 gap-12">
          <div className="md:col-span-1">
            <div className="flex items-center space-x-3 mb-4">
              <img
                src={logo}
                alt="OTODIAL Logo"
                className="h-8 w-auto object-contain"
                onError={(e) => {
                  e.target.style.display = 'none';
                  const fallback = e.target.nextElementSibling;
                  if (fallback) fallback.classList.remove('hidden');
                }}
              />
              <div className="w-10 h-10 bg-gradient-to-br from-indigo-600 to-purple-600 rounded-lg flex items-center justify-center hidden">
                <span className="text-white font-bold text-xl">OD</span>
              </div>
              <span className="text-xl font-bold tracking-tight">OTODIAL</span>
            </div>
            <p className="text-gray-400 text-sm leading-relaxed mb-5">
              The browser-based cloud calling platform with a free US virtual number, two-way SMS, and fair telecom
              credit billing — built for cold callers, freelancers, remote teams, and sales agencies.
            </p>
            <ul className="space-y-1.5 text-xs text-gray-500 mb-5">
              <li>· <PrefetchLink to="/free-us-virtual-number" className="hover:text-gray-300 transition-colors">Free US virtual number included</PrefetchLink></li>
              <li>· <PrefetchLink to="/" className="hover:text-gray-300 transition-colors">Browser-based softphone &amp; cloud dialer</PrefetchLink></li>
              <li>· <PrefetchLink to="/" className="hover:text-gray-300 transition-colors">Outbound calling &amp; online SMS platform</PrefetchLink></li>
              <li>· <PrefetchLink to="/free-us-virtual-number" className="hover:text-gray-300 transition-colors">No VPN · no documentation · no SIM</PrefetchLink></li>
              <li>· <PrefetchLink to="/billing" className="hover:text-gray-300 transition-colors">Telecom credits &amp; Unlimited calling</PrefetchLink></li>
            </ul>
            <div className="flex space-x-3">
              <a
                href="https://www.x.com/otodial"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="OTODIAL on X"
                className="w-10 h-10 bg-gray-800 rounded-lg flex items-center justify-center hover:bg-gray-700 transition-colors"
              >
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                </svg>
              </a>
              <a
                href="https://www.instagram.com/otodial"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="OTODIAL on Instagram"
                className="w-10 h-10 bg-gray-800 rounded-lg flex items-center justify-center hover:bg-gray-700 transition-colors"
              >
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.79-4 4-4s4 1.791 4 4c0 2.21-1.79 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z" />
                </svg>
              </a>
              <a
                href="https://www.linkedin.com/company/otodial/"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="OTODIAL on LinkedIn"
                className="w-10 h-10 bg-gray-800 rounded-lg flex items-center justify-center hover:bg-gray-700 transition-colors"
              >
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M19 0h-14c-2.761 0-5 2.239-5 5v14c0 2.761 2.239 5 5 5h14c2.762 0 5-2.239 5-5v-14c0-2.761-2.238-5-5-5zm-11 19h-3v-11h3v11zm-1.5-12.268c-.966 0-1.75-.79-1.75-1.764s.784-1.764 1.75-1.764 1.75.79 1.75 1.764-.783 1.764-1.75 1.764zm13.5 12.268h-3v-5.604c0-3.368-4-3.113-4 0v5.604h-3v-11h3v1.765c1.396-2.586 7-2.777 7 2.476v6.759z" />
                </svg>
              </a>
            </div>
          </div>

          <div>
            <h4 className="font-semibold text-lg mb-4">Product</h4>
            <ul className="space-y-3">
              <li><PrefetchLink to="/billing" className="text-gray-400 hover:text-white transition-colors">Pricing &amp; Plans</PrefetchLink></li>
              <li><PrefetchLink to="/free-us-virtual-number" className="text-gray-400 hover:text-white transition-colors font-medium text-gray-300">Free US Virtual Number</PrefetchLink></li>
              <li><PrefetchLink to="/" className="text-gray-400 hover:text-white transition-colors">Browser Cloud Dialer</PrefetchLink></li>
              <li><PrefetchLink to="/" className="text-gray-400 hover:text-white transition-colors">Cold Calling Software</PrefetchLink></li>
              <li><PrefetchLink to={billingPlanUrl('Unlimited Call')} className="text-gray-400 hover:text-white transition-colors">Unlimited Calling Plan</PrefetchLink></li>
              <li><PrefetchLink to="/" className="text-gray-400 hover:text-white transition-colors">Telecom Credits</PrefetchLink></li>
              <li><PrefetchLink to="/free-us-virtual-number" className="text-gray-400 hover:text-white transition-colors">Google Voice Alternative</PrefetchLink></li>
              <li><PrefetchLink to="/free-us-virtual-number" className="text-gray-400 hover:text-white transition-colors">TextNow Alternative</PrefetchLink></li>
            </ul>
          </div>

          <div>
            <h4 className="font-semibold text-lg mb-4">Company</h4>
            <ul className="space-y-3">
              <li><PrefetchLink to="/contact" className="text-gray-400 hover:text-white transition-colors">About</PrefetchLink></li>
              <li><PrefetchLink to="/contact" className="text-gray-400 hover:text-white transition-colors">Contact</PrefetchLink></li>
              <li><PrefetchLink to="/blog" className="text-gray-400 hover:text-white transition-colors">Blog</PrefetchLink></li>
              <li><PrefetchLink to="/affiliate" className="text-gray-400 hover:text-white transition-colors">Affiliate</PrefetchLink></li>
            </ul>
          </div>

          <div>
            <h4 className="font-semibold text-lg mb-4">Support</h4>
            <ul className="space-y-3">
              <li><PrefetchLink to="/contact" className="text-gray-400 hover:text-white transition-colors">Help Center</PrefetchLink></li>
              <li><PrefetchLink to="/contact" className="text-gray-400 hover:text-white transition-colors">Get Support</PrefetchLink></li>
              <li><PrefetchLink to="/login" className="text-gray-400 hover:text-white transition-colors">Sign In</PrefetchLink></li>
              <li><PrefetchLink to="/signup" className="text-gray-400 hover:text-white transition-colors">Create Account</PrefetchLink></li>
            </ul>
          </div>
        </div>
      </div>

      <div className="border-t border-gray-800">
        <div className="max-w-7xl mx-auto px-4 py-6">
          <div className="flex flex-col md:flex-row justify-between items-center space-y-4 md:space-y-0">
            <div className="text-gray-400 text-sm">© 2026 OTODIAL. All rights reserved.</div>
            <div className="flex space-x-6 text-sm">
              <PrefetchLink to="/privacy" className="text-gray-400 hover:text-white transition-colors">Privacy Policy</PrefetchLink>
              <PrefetchLink to="/terms" className="text-gray-400 hover:text-white transition-colors">Terms of Service</PrefetchLink>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}

export default NewFooter;
