import http from 'k6/http';
import { sleep } from 'k6';

export const options = {
  vus: 3000,
  duration: '60s',
};

export default function () {
  http.get('http://34.71.203.93/public/');
  sleep(0);
}
