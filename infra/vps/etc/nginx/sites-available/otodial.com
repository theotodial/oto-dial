server {
    if ($host = www.otodial.com) {
        return 301 https://$host$request_uri;
    } # managed by Certbot


    if ($host = otodial.com) {
        return 301 https://$host$request_uri;
    } # managed by Certbot


    listen 80;
    server_name otodial.com www.otodial.com;
    return 301 https://$host$request_uri;




}

server {
    listen 443 ssl http2;
    server_name otodial.com www.otodial.com;
    ssl_certificate /etc/letsencrypt/live/otodial.com-0001/fullchain.pem; # managed by Certbot
    ssl_certificate_key /etc/letsencrypt/live/otodial.com-0001/privkey.pem; # managed by Certbot

    root /var/www/oto-dial/frontend/dist;
    index index.html;

    # FRONTEND
    location / {
        try_files $uri /index.html;
    }

    # BACKEND API
    location /api/ {
        proxy_pass http://127.0.0.1:5000;
        proxy_http_version 1.1;

        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        proxy_cache_bypass $http_upgrade;
    }


}
