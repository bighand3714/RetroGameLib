FROM nginx:alpine

ENV VITRINE_SERVER_URL=http://host.docker.internal:8780

COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY dist/ /usr/share/nginx/html/

EXPOSE 4173
