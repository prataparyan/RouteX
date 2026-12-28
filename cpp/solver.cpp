#include <algorithm>
#include <cmath>
#include <functional>
#include <iomanip>
#include <iostream>
#include <limits>
#include <numeric>
#include <queue>
#include <string>
#include <utility>
#include <vector>

using namespace std;
using Path = vector<int>;
using Matrix = vector<vector<double>>;
using Graph = vector<vector<pair<int,double>>>;
constexpr double INF = numeric_limits<double>::infinity();

vector<double> dijkstra(const Graph& graph, int start, Path& parent) {
    vector<double> dist(graph.size(), INF);
    parent.assign(graph.size(), -1);
    using State = pair<double,int>;
    priority_queue<State,vector<State>,greater<State>> pq;
    dist[start]=0;
    pq.emplace(0,start);
    while(!pq.empty()){
        const auto [cost,u]=pq.top();
        pq.pop();
        if(cost>dist[u])continue;
        for(const auto& [v,w]:graph[u]){
            if(cost+w < dist[v]){
                dist[v]=cost+w;
                parent[v]=u;
                pq.emplace(dist[v],v);
            }
        }
    }
    return dist;
}

double length(const Path& order,const Matrix& dist,bool loop){
    double sum=0;
    for(size_t i=1;i<order.size();++i)sum+=dist[order[i-1]][order[i]];
    return sum+(loop?dist[order.back()][0]:0);
}

Path nearest(const Matrix& dist){
    Path order{0};
    vector<bool> used(dist.size());
    used[0]=true;
    while(order.size()<dist.size()){
        int pick=-1;
        const int at=order.back();
        for(size_t j=1;j<dist.size();++j)
            if(!used[j]&&(pick<0||dist[at][j]<dist[at][pick]))pick=static_cast<int>(j);
        used[pick]=true;
        order.push_back(pick);
    }
    return order;
}

// Streets may be one-way. Reversing a segment changes its internal costs too.
Path two_opt(Path p,const Matrix& dist,bool loop){
    double best=length(p,dist,loop);
    for(int pass=0;pass<80;++pass){
        Path next=p;
        for(size_t i=1;i+1<p.size();++i){
            for(size_t j=i+1;j<p.size();++j){
                reverse(p.begin()+i,p.begin()+j+1);
                double score=length(p,dist,loop);
                if(score+1e-7<best){best=score;next=p;}
                reverse(p.begin()+i,p.begin()+j+1);
            }
        }
        if(next==p)break;
        p=next;
    }
    return p;
}

// Held–Karp. The depot is fixed, so masks contain only deliveries.
Path exact(const Matrix& d,bool loop){
    const int n=static_cast<int>(d.size())-1;
    if(n==0)return {0};
    const int full=(1<<n)-1;
    Matrix dp(full+1,vector<double>(n,INF));
    vector<Path> prev(full+1,Path(n,-1));
    for(int v=0;v<n;v++)dp[1<<v][v]=d[0][v+1];
    for(int mask=1;mask<=full;mask++){
        for(int v=0;v<n;v++)if(mask&(1<<v)){
            const int rest=mask^(1<<v);
            for(int u=0;u<n;u++)if(rest&(1<<u)){
                double cost=dp[rest][u]+d[u+1][v+1];
                if(cost<dp[mask][v]){
                    dp[mask][v]=cost;
                    prev[mask][v]=u;
                }
            }
        }
    }
    int last=-1;
    double best=INF;
    for(int v=0;v<n;v++){
        double score=dp[full][v]+(loop?d[v+1][0]:0);
        if(score<best){last=v;best=score;}
    }
    Path p;
    for(int mask=full;mask;){
        p.push_back(last+1);
        int before=prev[mask][last];
        mask^=1<<last;
        last=before;
    }
    p.push_back(0);
    reverse(p.begin(),p.end());
    return p;
}

void array_json(const Path& path){
    cout<<'[';
    for(size_t i=0;i<path.size();i++) cout<<(i?",":"")<<path[i];
    cout<<']';
}

int main(int argc, char** argv){
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    cout<<fixed<<setprecision(4);
    int n,m,k,loop;
    if(!(cin>>n>>m>>k>>loop)||n<1||n>60000||m<0||m>400000||k<1||k>51)return 1;
    Graph graph(n);
    for(int i=0;i<m;i++){
        int u,v;
        double w;
        if(!(cin>>u>>v>>w)||u<0||u>=n||v<0||v>=n||w<0||!isfinite(w))return 1;
        graph[u].emplace_back(v,w);
    }
    Path nodes(k);
    for(int& u:nodes)if(!(cin>>u)||u<0||u>=n)return 1;
    // A live trip can start away from its depot. Fixed urgent stops form
    // a prefix. Only the suffix after the final priority stop is optimized.
    int depot=nodes[0], fixed_count=0, avoid_first=0;
    if(cin>>depot){
        if(!(cin>>fixed_count)||depot<0||depot>=n||fixed_count<0||fixed_count>=k)return 1;
        if(cin>>avoid_first){
            if(avoid_first<0 || avoid_first>=k || (avoid_first && (fixed_count || k<3)))return 1;
        }
    }else depot=nodes[0];
    Matrix d(k,vector<double>(k));
    vector<Path> parent(k);
    for(int i=0;i<k;i++){
        auto cost=dijkstra(graph,nodes[i],parent[i]);
        for(int j=0;j<k;j++){
            d[i][j]=cost[j==0?depot:nodes[j]];
            // Only require paths the constrained solver can actually use.
            const bool needed=i<fixed_count ? j==i+1 :
                (j>fixed_count || (j==0 && loop));
            if(needed && !isfinite(d[i][j]))return 2;
        }
    }
    // Share one directed distance matrix across all candidate trip partitions.
    if(argc==2 && string(argv[1])=="--matrix"){
        cout<<'[';
        for(int i=0;i<k;++i){
            cout<<(i?",[":"[");
            for(int j=0;j<k;++j)cout<<(j?",":"")<<d[i][j];
            cout<<']';
        }
        cout<<']';
        return 0;
    }
    const int size=k-fixed_count;
    Matrix tail(size,vector<double>(size));
    for(int i=0;i<size;i++)
        for(int j=0;j<size;j++)
            tail[i][j]=d[i+fixed_count][j==0?0:j+fixed_count];
    // Only the initial transition is forbidden. Dijkstra paths, the FIFO
    // benchmark and later visits to the customer retain their actual costs.
    if(avoid_first)tail[0][avoid_first]=INF;
    Path base(size);
    iota(base.begin(),base.end(),0);
    auto expand=[&](const Path& suffix){
        Path p(fixed_count);
        iota(p.begin(),p.end(),0);
        for(int v:suffix)p.push_back(fixed_count+v);
        return p;
    };
    const Path original=expand(base);
    const Path seed=nearest(tail);
    const Path greedy=expand(seed);
    Path heuristic=expand(two_opt(seed,tail,loop));
    Path fallback=expand(two_opt(base,tail,loop));
    if((!avoid_first || fallback[1]!=avoid_first) && length(fallback,d,loop)<length(heuristic,d,loop))heuristic=fallback;
    const Path best=size<=13?expand(exact(tail,loop)):heuristic;
    auto emit=[&](Path p){
        cout<<"{\"meters\":"<<length(p,d,loop)<<",\"order\":";
        if(loop && (p.size()>1 || nodes[0]!=depot))p.push_back(0);
        array_json(p);
        cout<<",\"legs\":[";
        for(size_t i=1;i<p.size();i++){
            int from=p[i-1],to=p[i];
            Path segment;
            for(int v=(to==0?depot:nodes[to]);v!=-1;v=parent[from][v])segment.push_back(v);
            reverse(segment.begin(),segment.end());
            if(i>1)cout<<',';
            cout<<"{\"meters\":"<<d[from][to]<<",\"path\":";
            array_json(segment);
            cout<<'}';
        }
        cout<<"]}";
    };
    cout<<"{\"exact\":"<<(size<=13?"true":"false")<<",\"nearestMeters\":"<<length(greedy,d,loop)
        <<",\"twoOptMeters\":"<<length(heuristic,d,loop)<<",\"original\":";
    emit(original);
    cout<<",\"optimized\":";
    emit(best);
    cout<<"}\n";
}
